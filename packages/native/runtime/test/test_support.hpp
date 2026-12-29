#ifndef TEST_SUPPORT_HPP_
#define TEST_SUPPORT_HPP_

#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <filesystem>
#include <iostream>
#include <iterator>
#include <memory>
#include <mutex>
#include <rclcpp/rclcpp.hpp>
#include <stop_token>
#include <string>
#include <thread>

namespace test_support
{
// Keeps test nodes away from the domain of a real robot. Runs that overlap, such as one per RMW,
// need different domains because they would answer each other: set RAIS_TEST_DOMAIN_ID.
inline const std::size_t DOMAIN_ID = [] {
  const char * value = std::getenv("RAIS_TEST_DOMAIN_ID");
  return value == nullptr ? std::size_t{77} : static_cast<std::size_t>(std::stoul(value));
}();

// A join() that never returns cannot be cancelled, so a hang ends the whole test process.
class Watchdog
{
public:
  explicit Watchdog(std::chrono::seconds limit)
  : thread_([limit](std::stop_token token) {
      std::mutex mutex;
      std::condition_variable_any cv;
      std::unique_lock<std::mutex> lock(mutex);
      cv.wait_for(lock, token, limit, [] { return false; });
      if (!token.stop_requested()) {
        std::cerr << "[  HANG    ] no progress within " << limit.count() << " s" << std::endl;
        std::_Exit(EXIT_FAILURE);
      }
    })
  {
  }

private:
  std::jthread thread_;
};

inline std::ptrdiff_t thread_count()
{
  namespace fs = std::filesystem;
  return std::distance(fs::directory_iterator("/proc/self/task"), fs::directory_iterator());
}

// Polls because the change happens on another thread. Returns false when the time runs out.
template <typename Predicate>
bool wait_until(Predicate predicate, std::chrono::milliseconds timeout)
{
  const auto deadline = std::chrono::steady_clock::now() + timeout;
  while (!predicate()) {
    if (std::chrono::steady_clock::now() >= deadline) {
      return false;
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  return true;
}

// Every node serves its parameters through its executor, so an answer proves that the node is in
// this domain and that spin() runs.
inline bool answers_requests(const std::string & node_name, std::size_t domain_id)
{
  using namespace std::chrono_literals;

  rclcpp::InitOptions init_options;
  init_options.auto_initialize_logging(false);
  init_options.set_domain_id(domain_id);
  auto context = std::make_shared<rclcpp::Context>();
  context->init(0, nullptr, init_options);

  bool answered = false;
  {
    auto node =
      std::make_shared<rclcpp::Node>("runtime_test", rclcpp::NodeOptions().context(context));
    rclcpp::ExecutorOptions options;
    options.context = context;
    auto executor = std::make_shared<rclcpp::executors::SingleThreadedExecutor>(options);
    rclcpp::SyncParametersClient client(executor, node, node_name);
    answered =
      client.wait_for_service(5s) && client.get_parameters({"use_sim_time"}, 3s).size() == 1;
  }
  context->shutdown("test finished");
  return answered;
}
}  // namespace test_support

#endif  // TEST_SUPPORT_HPP_

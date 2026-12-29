#ifndef RAIS__RUNTIME__RUNTIME_IMPL_HPP_
#define RAIS__RUNTIME__RUNTIME_IMPL_HPP_

#include <atomic>
#include <cstdint>
#include <memory>
#include <mutex>
#include <rclcpp/rclcpp.hpp>
#include <string>
#include <thread>

#include "rais/core/diagnostics.hpp"
#include "rais/runtime/runtime.hpp"
#include "subscription_state.hpp"

namespace rais::runtime
{
struct Runtime::Impl
{
  explicit Impl(const RuntimeOptions & runtime_options) : options(runtime_options) {}

  // The only writer of the state. An empty error keeps the last one, so the cause of a failure
  // can still be read after stop().
  void set_state(core::RuntimeState state, const std::string & error = "")
  {
    std::lock_guard<std::mutex> lock(this->diagnostics_mutex);
    this->diagnostics.state = state;
    if (!error.empty()) {
      this->diagnostics.last_error = error;
    }
  }

  const RuntimeOptions options;

  // Held by every public function that uses the ROS objects. The executor thread never takes it.
  std::mutex control_mutex;
  bool started{false};
  rclcpp::Context::SharedPtr context;
  rclcpp::Node::SharedPtr node;
  std::unique_ptr<rclcpp::executors::SingleThreadedExecutor> executor;
  rclcpp::SubscriptionBase::SharedPtr subscription;
  std::uint32_t last_subscription_id{0};
  std::thread spin_thread;
  std::atomic<bool> closing{false};  // stop() was requested, so the end of spin() is no failure

  std::mutex diagnostics_mutex;  // guards the two members below
  core::Diagnostics diagnostics;
  std::shared_ptr<SubscriptionState> subscription_state;  // the latest one, also when it is closed
};
}  // namespace rais::runtime

#endif  // RAIS__RUNTIME__RUNTIME_IMPL_HPP_

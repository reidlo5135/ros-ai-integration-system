#ifndef ROIS__RUNTIME__RUNTIME_IMPL_HPP_
#define ROIS__RUNTIME__RUNTIME_IMPL_HPP_

#include <atomic>
#include <mutex>
#include <rclcpp/rclcpp.hpp>
#include <string>
#include <thread>

#include "rois/core/diagnostics/diagnostics.hpp"
#include "rois/runtime/runtime.hpp"

namespace rois::runtime
{
struct Runtime::Impl
{
  explicit Impl(const RuntimeOptions & runtime_options) : options(runtime_options) {}

  // The only writer of diagnostics. An empty error keeps the last one, so the cause of a failure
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
  rclcpp::Context::SharedPtr context;
  rclcpp::Node::SharedPtr node;
  std::unique_ptr<rclcpp::executors::SingleThreadedExecutor> executor;

  rois::core::Diagnostics diagnostics;
  std::mutex diagnostics_mutex;
  std::thread spin_thread;
  std::atomic<bool> closing{false};  // stop() was requested, so the end of spin() is no failure
};
}  // namespace rois::runtime

#endif  // ROIS__RUNTIME__RUNTIME_IMPL_HPP_

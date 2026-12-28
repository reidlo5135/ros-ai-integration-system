#ifndef ROIS__RUNTIME__RUNTIME_IMPL_HPP_
#define ROIS__RUNTIME__RUNTIME_IMPL_HPP_

#include <atomic>
#include <mutex>
#include <rclcpp/rclcpp.hpp>
#include <thread>

#include "rois/core/diagnostics/diagnostics.hpp"
#include "rois/runtime/runtime.hpp"

namespace rois::runtime
{
struct Runtime::Impl
{
  rclcpp::Context::SharedPtr context;
  rclcpp::Node::SharedPtr node;
  std::unique_ptr<rclcpp::executors::SingleThreadedExecutor> executor;

  rois::core::Diagnostics diagnostics;
  std::mutex diagnostics_mutex;
  std::thread spin_thread;
  std::atomic<bool> closing{false};
};
}  // namespace rois::runtime

#endif  // ROIS__RUNTIME__RUNTIME_IMPL_HPP_

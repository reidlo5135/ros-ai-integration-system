#ifndef RAIS__RUNTIME__SUBSCRIPTION_STATE_HPP_
#define RAIS__RUNTIME__SUBSCRIPTION_STATE_HPP_

#include <atomic>
#include <cstdint>
#include <mutex>
#include <nav_msgs/msg/odometry.hpp>

#include "rais/core/diagnostics.hpp"
#include "rais/core/types.hpp"
#include "rais/runtime/runtime.hpp"

namespace rais::runtime
{
// What the ROS callbacks of one subscription use. They hold it through a shared_ptr, because a
// callback can still be running after the rclcpp subscription is released.
class SubscriptionState
{
public:
  SubscriptionState(
    std::uint32_t id, core::SourceClock source_clock, Runtime::OdometryHandler handler);

  std::uint32_t id() const
  {
    return id_;
  }

  // Executor thread.
  void on_message(const nav_msgs::msg::Odometry & message);
  void on_matched(std::size_t current_count);
  void on_incompatible_qos(std::uint64_t total_count);

  // Waits for a running handler and then releases it, so no sample follows once this returns.
  void close();

  void write_to(core::Diagnostics & diagnostics) const;

private:
  const std::uint32_t id_;
  const core::SourceClock source_clock_;

  std::mutex gate_;  // held while the handler runs
  Runtime::OdometryHandler handler_;

  std::atomic<std::uint64_t> received_{0};
  std::atomic<std::uint64_t> rejected_{0};
  std::atomic<std::size_t> matched_publishers_{0};
  std::atomic<std::uint64_t> incompatible_qos_{0};
};
}  // namespace rais::runtime

#endif  // RAIS__RUNTIME__SUBSCRIPTION_STATE_HPP_

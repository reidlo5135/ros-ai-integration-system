#include "subscription_state.hpp"

#include <chrono>
#include <utility>

#include "ros_mapper.hpp"

namespace rais::runtime
{
namespace
{
template <typename Clock>
std::int64_t now_ns()
{
  return std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now().time_since_epoch())
    .count();
}
}  // namespace

SubscriptionState::SubscriptionState(
  std::uint32_t id, core::SourceClock source_clock, Runtime::OdometryHandler handler)
: id_(id), source_clock_(source_clock), handler_(std::move(handler))
{
}

void SubscriptionState::on_message(const nav_msgs::msg::Odometry & message)
{
  // First, so that the measured latency includes everything below.
  const std::int64_t mono_ns = now_ns<std::chrono::steady_clock>();
  const std::int64_t unix_ns = now_ns<std::chrono::system_clock>();

  std::lock_guard<std::mutex> lock(gate_);
  if (!handler_) {
    return;
  }

  // Before the check: a gap in the sequence then shows a rejected or dropped sample.
  const std::uint64_t sequence = ++received_;
  auto sample = to_sample(message);
  if (!sample) {
    ++rejected_;
    return;
  }
  sample->subscription_id = id_;
  sample->sequence = sequence;
  sample->source_clock = source_clock_;
  sample->received_unix_ns = unix_ns;
  sample->received_mono_ns = mono_ns;
  handler_(std::move(*sample));
}

void SubscriptionState::on_matched(std::size_t current_count)
{
  matched_publishers_ = current_count;
}

void SubscriptionState::on_incompatible_qos(std::uint64_t total_count)
{
  incompatible_qos_ = total_count;
}

void SubscriptionState::close()
{
  std::lock_guard<std::mutex> lock(gate_);
  handler_ = nullptr;
}

void SubscriptionState::write_to(core::Diagnostics & diagnostics) const
{
  diagnostics.subscription_id = id_;
  diagnostics.received = received_;
  diagnostics.rejected = rejected_;
  diagnostics.matched_publishers = matched_publishers_;
  diagnostics.incompatible_qos = incompatible_qos_;
}
}  // namespace rais::runtime

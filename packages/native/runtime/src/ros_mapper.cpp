#include "ros_mapper.hpp"

#include <limits>

namespace rais::runtime
{
std::optional<core::OdometrySample> to_sample(const nav_msgs::msg::Odometry & message)
{
  // Before any copy: a long string must not cost an allocation.
  if (
    message.header.frame_id.size() > core::MAX_FRAME_ID_LENGTH ||
    message.child_frame_id.size() > core::MAX_FRAME_ID_LENGTH) {
    return std::nullopt;
  }

  core::OdometrySample sample;
  const auto & stamp = message.header.stamp;
  if (stamp.sec != 0 || stamp.nanosec != 0) {
    sample.source_time = core::Time{stamp.sec, stamp.nanosec};
  }
  sample.frame_id = message.header.frame_id;
  sample.child_frame_id = message.child_frame_id;

  const auto & pose = message.pose.pose;
  sample.position = {pose.position.x, pose.position.y, pose.position.z};
  sample.orientation = {
    pose.orientation.x, pose.orientation.y, pose.orientation.z, pose.orientation.w};
  const auto & twist = message.twist.twist;
  sample.linear_velocity = {twist.linear.x, twist.linear.y, twist.linear.z};
  sample.angular_velocity = {twist.angular.x, twist.angular.y, twist.angular.z};
  return sample;
}

rclcpp::QoS to_qos(const core::QosProfile & profile)
{
  // DDS keeps the depth in a signed 32-bit integer.
  if (profile.depth == 0 || profile.depth > std::numeric_limits<std::int32_t>::max()) {
    throw core::Error(core::ErrorCode::INVALID_ARGUMENT, "QoS depth is out of range");
  }
  rclcpp::QoS qos{rclcpp::KeepLast(profile.depth)};
  if (profile.reliability == core::Reliability::RELIABLE) {
    qos.reliable();
  } else {
    qos.best_effort();
  }
  if (profile.durability == core::Durability::TRANSIENT_LOCAL) {
    qos.transient_local();
  } else {
    qos.durability_volatile();
  }
  return qos;
}
}  // namespace rais::runtime

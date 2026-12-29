#ifndef RAIS__RUNTIME__ROS_MAPPER_HPP_
#define RAIS__RUNTIME__ROS_MAPPER_HPP_

#include <nav_msgs/msg/odometry.hpp>
#include <optional>
#include <rclcpp/qos.hpp>

#include "rais/core/types.hpp"

namespace rais::runtime
{
// Copies the message fields. The subscription fills in the ID, the sequence, the clock and the
// receive times. Returns nullopt when a frame name is longer than MAX_FRAME_ID_LENGTH.
std::optional<core::OdometrySample> to_sample(const nav_msgs::msg::Odometry & message);

rclcpp::QoS to_qos(const core::QosProfile & profile);
}  // namespace rais::runtime

#endif  // RAIS__RUNTIME__ROS_MAPPER_HPP_

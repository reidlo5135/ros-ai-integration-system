// Publishes odometry with known values until its stdin closes, so it ends with the test that
// started it. ROS_DOMAIN_ID selects the domain.
//
//   odometry_publisher <topic> <period in us> <reliable|best_effort> [every n-th frame too long]
//
// Message n has: stamp n s and n ns, position (n, NaN, +infinity), orientation (0, 0, 0, 1),
// linear velocity (-n, 0, 0), angular velocity (0, 0, -infinity).
#include <poll.h>
#include <unistd.h>

#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <iostream>
#include <limits>
#include <nav_msgs/msg/odometry.hpp>
#include <rclcpp/rclcpp.hpp>
#include <string>
#include <thread>

namespace
{
bool stdin_closed()
{
  pollfd input{STDIN_FILENO, POLLIN, 0};
  char buffer[16];
  return poll(&input, 1, 0) > 0 && read(STDIN_FILENO, buffer, sizeof(buffer)) <= 0;
}
}  // namespace

int main(int argc, char ** argv)
{
  if (argc < 4) {
    std::cerr << "usage: odometry_publisher <topic> <period us> <reliable|best_effort> [n]\n";
    return EXIT_FAILURE;
  }
  const std::chrono::microseconds period(std::stol(argv[2]));
  const std::uint32_t long_frame_every =
    argc > 4 ? static_cast<std::uint32_t>(std::stoul(argv[4])) : 0;
  rclcpp::QoS qos(1000);
  if (std::string(argv[3]) == "best_effort") {
    qos.best_effort();
  }

  rclcpp::init(1, argv);
  {
    const auto node = std::make_shared<rclcpp::Node>("rais_test_publisher");
    const auto publisher = node->create_publisher<nav_msgs::msg::Odometry>(argv[1], qos);
    auto next = std::chrono::steady_clock::now();
    for (std::uint32_t n = 1; rclcpp::ok() && !stdin_closed(); ++n) {
      nav_msgs::msg::Odometry message;
      message.header.stamp.sec = static_cast<std::int32_t>(n);
      message.header.stamp.nanosec = n;
      message.header.frame_id = "odom";
      message.child_frame_id =
        long_frame_every != 0 && n % long_frame_every == 0 ? std::string(1000, 'x') : "base_link";
      message.pose.pose.position.x = n;
      message.pose.pose.position.y = std::numeric_limits<double>::quiet_NaN();
      message.pose.pose.position.z = std::numeric_limits<double>::infinity();
      message.twist.twist.linear.x = -static_cast<double>(n);
      message.twist.twist.angular.z = -std::numeric_limits<double>::infinity();
      publisher->publish(message);
      next += period;
      std::this_thread::sleep_until(next);
    }
  }
  rclcpp::shutdown();
  return EXIT_SUCCESS;
}

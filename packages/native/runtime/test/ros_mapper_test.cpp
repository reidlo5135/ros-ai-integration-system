#include "ros_mapper.hpp"

#include <gtest/gtest.h>

#include <cmath>
#include <limits>
#include <string>

using rais::core::MAX_FRAME_ID_LENGTH;
using rais::runtime::to_qos;
using rais::runtime::to_sample;

TEST(RosMapper, CopiesEveryField)
{
  nav_msgs::msg::Odometry message;
  message.header.stamp.sec = 12;
  message.header.stamp.nanosec = 34;
  message.header.frame_id = "odom";
  message.child_frame_id = "base_link";
  message.pose.pose.position.x = 1.0;
  message.pose.pose.position.y = 2.0;
  message.pose.pose.position.z = 3.0;
  message.pose.pose.orientation.x = 0.1;
  message.pose.pose.orientation.y = 0.2;
  message.pose.pose.orientation.z = 0.3;
  message.pose.pose.orientation.w = 0.4;
  message.twist.twist.linear.x = 4.0;
  message.twist.twist.linear.y = 5.0;
  message.twist.twist.linear.z = 6.0;
  message.twist.twist.angular.x = 7.0;
  message.twist.twist.angular.y = 8.0;
  message.twist.twist.angular.z = 9.0;

  const auto sample = to_sample(message);
  ASSERT_TRUE(sample);
  ASSERT_TRUE(sample->source_time);
  EXPECT_EQ(sample->source_time->sec, 12);
  EXPECT_EQ(sample->source_time->nanosec, 34u);
  EXPECT_EQ(sample->frame_id, "odom");
  EXPECT_EQ(sample->child_frame_id, "base_link");
  EXPECT_EQ(sample->position.x, 1.0);
  EXPECT_EQ(sample->position.y, 2.0);
  EXPECT_EQ(sample->position.z, 3.0);
  EXPECT_EQ(sample->orientation.x, 0.1);
  EXPECT_EQ(sample->orientation.y, 0.2);
  EXPECT_EQ(sample->orientation.z, 0.3);
  EXPECT_EQ(sample->orientation.w, 0.4);
  EXPECT_EQ(sample->linear_velocity.x, 4.0);
  EXPECT_EQ(sample->linear_velocity.y, 5.0);
  EXPECT_EQ(sample->linear_velocity.z, 6.0);
  EXPECT_EQ(sample->angular_velocity.x, 7.0);
  EXPECT_EQ(sample->angular_velocity.y, 8.0);
  EXPECT_EQ(sample->angular_velocity.z, 9.0);
}

TEST(RosMapper, KeepsNonFiniteValues)
{
  nav_msgs::msg::Odometry message;
  message.pose.pose.position.x = std::numeric_limits<double>::quiet_NaN();
  message.pose.pose.position.y = std::numeric_limits<double>::infinity();
  message.pose.pose.position.z = -std::numeric_limits<double>::infinity();
  const auto sample = to_sample(message);
  ASSERT_TRUE(sample);
  EXPECT_TRUE(std::isnan(sample->position.x));
  EXPECT_EQ(sample->position.y, std::numeric_limits<double>::infinity());
  EXPECT_EQ(sample->position.z, -std::numeric_limits<double>::infinity());
}

TEST(RosMapper, ZeroStampMeansNoSourceTime)
{
  const auto sample = to_sample(nav_msgs::msg::Odometry());
  ASSERT_TRUE(sample);
  EXPECT_FALSE(sample->source_time);
}

TEST(RosMapper, RejectsLongFrameNames)
{
  nav_msgs::msg::Odometry message;
  message.header.frame_id = std::string(MAX_FRAME_ID_LENGTH, 'a');
  message.child_frame_id = std::string(MAX_FRAME_ID_LENGTH, 'b');
  EXPECT_TRUE(to_sample(message)) << "the limit itself is allowed";

  message.header.frame_id += 'a';
  EXPECT_FALSE(to_sample(message));
  message.header.frame_id = "odom";
  message.child_frame_id += 'b';
  EXPECT_FALSE(to_sample(message));
}

TEST(RosMapper, MapsQosAndChecksDepth)
{
  const auto qos = to_qos(
    {.reliability = rais::core::Reliability::BEST_EFFORT,
     .durability = rais::core::Durability::TRANSIENT_LOCAL,
     .depth = 7});
  EXPECT_EQ(qos.reliability(), rclcpp::ReliabilityPolicy::BestEffort);
  EXPECT_EQ(qos.durability(), rclcpp::DurabilityPolicy::TransientLocal);
  EXPECT_EQ(qos.depth(), 7u);
  EXPECT_THROW(to_qos({.depth = 0}), rais::core::Error);
  EXPECT_THROW(to_qos({.depth = std::numeric_limits<std::size_t>::max()}), rais::core::Error);
}

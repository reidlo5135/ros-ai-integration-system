#include <gtest/gtest.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <functional>
#include <mutex>
#include <nav_msgs/msg/odometry.hpp>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#include "rais/core/bounded_queue.hpp"
#include "rais/runtime/runtime.hpp"
#include "test_support.hpp"

using namespace std::chrono_literals;
using rais::core::BoundedQueue;
using rais::core::Error;
using rais::core::ErrorCode;
using rais::core::OdometrySample;
using rais::core::Reliability;
using rais::core::RuntimeState;
using rais::core::SubscriptionSpec;
using rais::runtime::Runtime;
using rais::runtime::RuntimeOptions;
using test_support::wait_until;
using test_support::Watchdog;

namespace
{
constexpr const char * TOPIC = "/rais_test/odom";

// Publishes from its own context, as another process would. Message n has position.x == n.
class Publisher
{
public:
  using Edit = std::function<void(nav_msgs::msg::Odometry &, std::uint64_t n)>;

  explicit Publisher(rclcpp::QoS qos = rclcpp::QoS(100).reliable())
  : context_(std::make_shared<rclcpp::Context>())
  {
    rclcpp::InitOptions options;
    options.auto_initialize_logging(false);
    options.set_domain_id(test_support::DOMAIN_ID);
    context_->init(0, nullptr, options);
    node_ = std::make_shared<rclcpp::Node>(
      "rais_test_publisher", rclcpp::NodeOptions().context(context_));
    publisher_ = node_->create_publisher<nav_msgs::msg::Odometry>(TOPIC, qos);
  }

  ~Publisher()
  {
    thread_ = {};  // joins
    publisher_.reset();
    node_.reset();
    context_->shutdown("test finished");
  }

  void publish(const Edit & edit = {})
  {
    nav_msgs::msg::Odometry message;
    const std::uint64_t n = ++count_;
    message.header.frame_id = "odom";
    message.child_frame_id = "base_link";
    message.pose.pose.position.x = static_cast<double>(n);
    if (edit) {
      edit(message, n);
    }
    publisher_->publish(message);
  }

  void publish_every(std::chrono::microseconds period)
  {
    thread_ = std::jthread([this, period](std::stop_token token) {
      while (!token.stop_requested()) {
        publish();
        std::this_thread::sleep_for(period);
      }
    });
  }

  std::size_t subscribers() const
  {
    return publisher_->get_subscription_count();
  }

private:
  rclcpp::Context::SharedPtr context_;
  rclcpp::Node::SharedPtr node_;
  rclcpp::Publisher<nav_msgs::msg::Odometry>::SharedPtr publisher_;
  std::uint64_t count_{0};
  std::jthread thread_;
};

// Collects samples from the executor thread.
class Samples
{
public:
  Runtime::OdometryHandler handler()
  {
    return [this](OdometrySample sample) {
      std::lock_guard<std::mutex> lock(mutex_);
      samples_.push_back(std::move(sample));
    };
  }

  std::vector<OdometrySample> all() const
  {
    std::lock_guard<std::mutex> lock(mutex_);
    return samples_;
  }

  bool reaches(std::size_t count) const
  {
    return wait_until([this, count] { return all().size() >= count; }, 5s);
  }

private:
  mutable std::mutex mutex_;
  std::vector<OdometrySample> samples_;
};

class SubscriptionTest : public testing::Test
{
protected:
  SubscriptionTest() : watchdog_(60s), runtime_(RuntimeOptions(test_support::DOMAIN_ID, "rais_sdk"))
  {
    runtime_.start();
  }

  bool matched(const Publisher & publisher)
  {
    return wait_until(
      [&] {
        return runtime_.diagnostics().matched_publishers == 1 && publisher.subscribers() == 1;
      },
      5s);
  }

  static ErrorCode code_of(const std::function<void()> & call)
  {
    try {
      call();
    } catch (const Error & e) {
      return e.code();
    }
    ADD_FAILURE() << "no rais::core::Error was thrown";
    return ErrorCode::INTERNAL_ERROR;
  }

  Watchdog watchdog_;
  Runtime runtime_;
};
}  // namespace

// T02

TEST_F(SubscriptionTest, ListsNameAndTypeOfDiscoveredTopic)
{
  Publisher publisher;
  const auto found = [this] {
    const auto topics = runtime_.list_topics();
    return std::any_of(topics.begin(), topics.end(), [](const auto & topic) {
      return topic.name == TOPIC &&
             topic.types == std::vector<std::string>{"nav_msgs/msg/Odometry"};
    });
  };
  EXPECT_TRUE(wait_until(found, 5s));
}

TEST_F(SubscriptionTest, DeliversValuesInOrderFromSequenceOne)
{
  Publisher publisher;
  Samples samples;
  const auto id = runtime_.subscribe_odometry(
    {.topic = TOPIC, .source_clock = rais::core::SourceClock::ROS}, samples.handler());
  EXPECT_GT(id, 0u);
  ASSERT_TRUE(matched(publisher));
  for (int n = 0; n < 5; ++n) {
    publisher.publish();
  }
  ASSERT_TRUE(samples.reaches(5));

  const auto received = samples.all();
  const auto mono_now = std::chrono::steady_clock::now().time_since_epoch();
  for (std::size_t n = 0; n < received.size(); ++n) {
    EXPECT_EQ(received[n].subscription_id, id);
    EXPECT_EQ(received[n].sequence, n + 1);
    EXPECT_EQ(received[n].position.x, static_cast<double>(n + 1));
    EXPECT_EQ(received[n].frame_id, "odom");
    EXPECT_EQ(received[n].child_frame_id, "base_link");
    EXPECT_EQ(received[n].source_clock, rais::core::SourceClock::ROS);
    EXPECT_GT(received[n].received_unix_ns, 1'600'000'000'000'000'000);
    EXPECT_LE(std::chrono::nanoseconds(received[n].received_mono_ns), mono_now);
  }
  EXPECT_EQ(runtime_.diagnostics().received, 5u);
}

TEST_F(SubscriptionTest, NoSampleAfterUnsubscribeReturns)
{
  Publisher publisher;
  publisher.publish_every(50us);
  for (int n = 0; n < 20; ++n) {
    SCOPED_TRACE(n);
    std::atomic<std::uint64_t> calls{0};
    const auto id =
      runtime_.subscribe_odometry({.topic = TOPIC}, [&calls](OdometrySample) { ++calls; });
    ASSERT_EQ(id, static_cast<std::uint32_t>(n + 1));
    ASSERT_TRUE(wait_until([&calls] { return calls > 0; }, 5s));
    runtime_.unsubscribe(id);
    const auto after = calls.load();
    std::this_thread::sleep_for(5ms);  // about 100 more messages
    ASSERT_EQ(calls, after);
    ASSERT_EQ(runtime_.diagnostics().received, after);
  }
}

TEST_F(SubscriptionTest, NewSubscriptionStartsItsOwnSequence)
{
  Publisher publisher;
  Samples first;
  const auto first_id = runtime_.subscribe_odometry({.topic = TOPIC}, first.handler());
  ASSERT_TRUE(matched(publisher));
  publisher.publish();
  ASSERT_TRUE(first.reaches(1));
  runtime_.unsubscribe(first_id);

  Samples second;
  const auto second_id = runtime_.subscribe_odometry({.topic = TOPIC}, second.handler());
  EXPECT_NE(second_id, first_id);
  ASSERT_TRUE(matched(publisher));
  publisher.publish();
  ASSERT_TRUE(second.reaches(1));
  EXPECT_EQ(second.all().at(0).sequence, 1u);
  EXPECT_EQ(second.all().at(0).subscription_id, second_id);
}

TEST_F(SubscriptionTest, WrongCallsHaveAnErrorCode)
{
  const auto ignore = [](OdometrySample) {};
  EXPECT_EQ(
    code_of([&] { runtime_.subscribe_odometry({.topic = ""}, ignore); }),
    ErrorCode::INVALID_ARGUMENT);
  EXPECT_EQ(
    code_of([&] { runtime_.subscribe_odometry({.topic = TOPIC}, nullptr); }),
    ErrorCode::INVALID_ARGUMENT);
  EXPECT_EQ(
    code_of([&] { runtime_.subscribe_odometry({.topic = TOPIC, .qos = {.depth = 0}}, ignore); }),
    ErrorCode::INVALID_ARGUMENT);
  // rclcpp checks the name. Its exception is a std::invalid_argument, which the binding maps.
  EXPECT_THROW(
    runtime_.subscribe_odometry({.topic = "not a topic"}, ignore), std::invalid_argument);
  EXPECT_EQ(code_of([&] { runtime_.unsubscribe(1); }), ErrorCode::NOT_FOUND);

  const auto id = runtime_.subscribe_odometry({.topic = TOPIC}, ignore);
  EXPECT_EQ(id, 1u) << "a failed call must not use up an ID";
  EXPECT_EQ(
    code_of([&] { runtime_.subscribe_odometry({.topic = TOPIC}, ignore); }),
    ErrorCode::INVALID_STATE);
  EXPECT_EQ(code_of([&] { runtime_.unsubscribe(id + 1); }), ErrorCode::NOT_FOUND);

  runtime_.stop();
  EXPECT_EQ(code_of([&] { runtime_.list_topics(); }), ErrorCode::INVALID_STATE);
  EXPECT_EQ(code_of([&] { runtime_.unsubscribe(id); }), ErrorCode::INVALID_STATE);
  EXPECT_EQ(
    code_of([&] { runtime_.subscribe_odometry({.topic = TOPIC}, ignore); }),
    ErrorCode::INVALID_STATE);
}

// T03: each reason for "no data" has its own diagnostic values.

TEST_F(SubscriptionTest, MissingPublisherMatchesNothing)
{
  Samples samples;
  runtime_.subscribe_odometry({.topic = TOPIC}, samples.handler());
  std::this_thread::sleep_for(300ms);
  const auto diagnostics = runtime_.diagnostics();
  EXPECT_EQ(diagnostics.matched_publishers, 0u);
  EXPECT_EQ(diagnostics.incompatible_qos, 0u);
  EXPECT_EQ(diagnostics.received, 0u);
}

TEST_F(SubscriptionTest, IncompatibleQosIsCounted)
{
  Publisher publisher(rclcpp::QoS(10).best_effort());
  Samples samples;
  runtime_.subscribe_odometry(
    {.topic = TOPIC, .qos = {.reliability = Reliability::RELIABLE}}, samples.handler());
  EXPECT_TRUE(wait_until([this] { return runtime_.diagnostics().incompatible_qos > 0; }, 5s));
  publisher.publish();
  std::this_thread::sleep_for(100ms);
  const auto diagnostics = runtime_.diagnostics();
  EXPECT_EQ(diagnostics.matched_publishers, 0u);
  EXPECT_EQ(diagnostics.received, 0u);
}

TEST_F(SubscriptionTest, BestEffortAcceptsReliablePublisher)
{
  Publisher publisher;
  Samples samples;
  runtime_.subscribe_odometry(
    {.topic = TOPIC, .qos = {.reliability = Reliability::BEST_EFFORT}}, samples.handler());
  ASSERT_TRUE(matched(publisher));
  publisher.publish();
  EXPECT_TRUE(samples.reaches(1));
  EXPECT_EQ(runtime_.diagnostics().incompatible_qos, 0u);
}

TEST_F(SubscriptionTest, MatchedCountFollowsThePublisher)
{
  Samples samples;
  runtime_.subscribe_odometry({.topic = TOPIC}, samples.handler());
  {
    Publisher publisher;
    EXPECT_TRUE(matched(publisher));
  }
  EXPECT_TRUE(wait_until([this] { return runtime_.diagnostics().matched_publishers == 0; }, 5s));
}

TEST_F(SubscriptionTest, FullQueueCountsDropsAndLeavesAGap)
{
  Publisher publisher;
  BoundedQueue<OdometrySample> queue(3);
  runtime_.subscribe_odometry(
    {.topic = TOPIC}, [&queue](OdometrySample sample) { queue.try_push(std::move(sample)); });
  ASSERT_TRUE(matched(publisher));
  for (int n = 0; n < 10; ++n) {
    publisher.publish();
  }
  ASSERT_TRUE(wait_until([this] { return runtime_.diagnostics().received == 10; }, 5s));
  ASSERT_TRUE(wait_until([&queue] { return queue.stats().dropped == 7; }, 5s));
  EXPECT_EQ(queue.stats().high_water_mark, 3u);
  EXPECT_EQ(queue.drain_all().back().sequence, 3u) << "the oldest samples stay";

  publisher.publish();
  ASSERT_TRUE(wait_until([&queue] { return queue.stats().size == 1; }, 5s));
  EXPECT_EQ(queue.drain_all().at(0).sequence, 11u) << "the gap equals the drops";
  EXPECT_EQ(runtime_.diagnostics().rejected, 0u);
}

TEST_F(SubscriptionTest, RejectedMessageLeavesAGap)
{
  Publisher publisher;
  Samples samples;
  runtime_.subscribe_odometry({.topic = TOPIC}, samples.handler());
  ASSERT_TRUE(matched(publisher));
  publisher.publish();
  publisher.publish([](auto & message, auto) {
    message.child_frame_id = std::string(rais::core::MAX_FRAME_ID_LENGTH + 1, 'x');
  });
  publisher.publish();
  ASSERT_TRUE(samples.reaches(2));
  EXPECT_EQ(samples.all().at(0).sequence, 1u);
  EXPECT_EQ(samples.all().at(1).sequence, 3u);
  EXPECT_EQ(runtime_.diagnostics().rejected, 1u);
  EXPECT_EQ(runtime_.diagnostics().received, 3u);
}

// T06, C++ part

TEST_F(SubscriptionTest, HandlerExceptionMovesToFailed)
{
  Publisher publisher;
  runtime_.subscribe_odometry(
    {.topic = TOPIC}, [](OdometrySample) { throw std::runtime_error("thrown by the handler"); });
  ASSERT_TRUE(matched(publisher));
  publisher.publish();
  EXPECT_TRUE(
    wait_until([this] { return runtime_.diagnostics().state == RuntimeState::FAILED; }, 5s));
  EXPECT_EQ(runtime_.diagnostics().last_error, "thrown by the handler");
  EXPECT_EQ(code_of([this] { runtime_.list_topics(); }), ErrorCode::INVALID_STATE);
  runtime_.stop();
  EXPECT_EQ(runtime_.diagnostics().state, RuntimeState::STOPPED);
}

// The publisher starts second: with Fast DDS, a new participant can wait 3 s for the next
// announcement of one that is already running.
TEST(SubscriptionStop, NoSampleAfterStopReturnsWhileReceiving)
{
  for (int n = 0; n < 30; ++n) {
    SCOPED_TRACE(n);
    Watchdog watchdog(10s);
    std::atomic<std::uint64_t> calls{0};
    Runtime runtime(RuntimeOptions(test_support::DOMAIN_ID, "rais_sdk"));
    runtime.start();
    runtime.subscribe_odometry({.topic = TOPIC}, [&calls](OdometrySample) { ++calls; });
    Publisher publisher;
    publisher.publish_every(50us);
    ASSERT_TRUE(wait_until([&calls] { return calls > 0; }, 5s));
    runtime.stop();
    const auto after = calls.load();
    ASSERT_EQ(runtime.diagnostics().received, after) << "the last values stay readable";
    std::this_thread::sleep_for(2ms);
    ASSERT_EQ(calls, after);
  }
}

// diagnostics() is read while the other threads work. A sanitizer build checks the locking.
TEST(SubscriptionStop, DiagnosticsAndStopFromOtherThreads)
{
  Watchdog watchdog(30s);
  Publisher publisher;
  publisher.publish_every(100us);
  for (int n = 0; n < 10; ++n) {
    Runtime runtime(RuntimeOptions(test_support::DOMAIN_ID, "rais_sdk"));
    runtime.start();
    std::jthread reader([&runtime](std::stop_token token) {
      while (!token.stop_requested()) {
        runtime.diagnostics();
      }
    });
    runtime.subscribe_odometry({.topic = TOPIC}, [](OdometrySample) {});
    std::this_thread::sleep_for(5ms);
    std::jthread first([&runtime] { runtime.stop(); });
    std::jthread second([&runtime] { runtime.stop(); });
  }
}

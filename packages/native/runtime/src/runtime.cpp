#include "rais/runtime/runtime.hpp"

#include <rclcpp/rclcpp.hpp>
#include <string>
#include <thread>
#include <utility>

#include "ros_mapper.hpp"
#include "runtime_impl.hpp"

namespace rais::runtime
{
using core::Error;
using core::ErrorCode;

namespace
{
// ROS 2 computes the DDS ports from the domain ID. Above this value they do not fit in 16 bits.
constexpr std::size_t MAX_DOMAIN_ID = 232;
}  // namespace

Runtime::Runtime(const RuntimeOptions & options) : impl_(std::make_unique<Impl>(options)) {}
Runtime::~Runtime()
{
  this->stop();
}

void Runtime::start()
{
  auto & i = *this->impl_;
  std::lock_guard<std::mutex> lock(i.control_mutex);

  // Outside the try block: its catch would tear down the executor that is still running.
  if (i.started) {
    throw Error(ErrorCode::INVALID_STATE, "Runtime was already started. Create a new one");
  }
  if (i.options.domain_id > MAX_DOMAIN_ID) {
    throw Error(
      ErrorCode::INVALID_ARGUMENT, "domain ID must be 0 to " + std::to_string(MAX_DOMAIN_ID));
  }
  i.started = true;

  try {
    i.context = std::make_shared<rclcpp::Context>();
    rclcpp::InitOptions init_options;
    init_options.shutdown_on_signal = false;  // The host process decides when to stop.
    init_options.set_domain_id(i.options.domain_id);
    i.context->init(0, nullptr, init_options);

    i.node =
      std::make_shared<rclcpp::Node>(i.options.node_name, rclcpp::NodeOptions().context(i.context));

    rclcpp::ExecutorOptions options;
    options.context = i.context;
    i.executor = std::make_unique<rclcpp::executors::SingleThreadedExecutor>(options);
    i.executor->add_node(i.node);

    // Before spin(): the thread may fail at once, and RUNNING must not overwrite its FAILED.
    i.set_state(core::RuntimeState::RUNNING);
    this->spin();
  } catch (const std::exception & e) {
    this->teardown();
    i.set_state(core::RuntimeState::STOPPED, e.what());
    throw;
  }
}

void Runtime::spin()
{
  auto & i = *this->impl_;
  const rclcpp::Logger logger = i.node->get_logger();

  // An exception that escapes a std::thread ends the process, so the thread catches it here.
  i.spin_thread = std::thread([&i, logger] {
    std::string error = "spin ended unexpectedly";
    try {
      i.executor->spin();
    } catch (const std::exception & e) {
      RCLCPP_ERROR(logger, "executor stopped by an exception: %s", e.what());
      error = e.what();
    } catch (...) {
      RCLCPP_ERROR(logger, "executor stopped by an unknown exception");
      error = "unknown exception";
    }

    if (i.closing) {
      return;
    }
    i.set_state(core::RuntimeState::FAILED, error);
    if (i.options.on_failure) {
      try {
        i.options.on_failure(error);
      } catch (...) {
        RCLCPP_ERROR(logger, "the failure handler threw an exception");
      }
    }
  });
}

void Runtime::stop() noexcept
{
  auto & i = *this->impl_;
  std::lock_guard<std::mutex> lock(i.control_mutex);
  i.closing = true;
  if (i.subscription_state) {
    i.subscription_state->close();
  }
  if (i.context) {
    // Not Executor::cancel(): it has no effect when it runs before the thread enters spin().
    i.context->shutdown("Runtime stop");
  }
  if (i.spin_thread.joinable()) {
    i.spin_thread.join();
  }
  this->teardown();
  i.set_state(core::RuntimeState::STOPPED);
}

void Runtime::teardown()
{
  auto & i = *this->impl_;
  i.subscription.reset();
  i.executor.reset();
  i.node.reset();
  if (i.context && i.context->is_valid()) {
    i.context->shutdown("Runtime teardown");
  }
  i.context.reset();
}

void Runtime::require_running() const
{
  const core::Diagnostics now = this->diagnostics();
  if (now.state == core::RuntimeState::FAILED) {
    throw Error(ErrorCode::INVALID_STATE, "Runtime has failed: " + now.last_error);
  }
  if (now.state != core::RuntimeState::RUNNING) {
    throw Error(ErrorCode::INVALID_STATE, "Runtime is not running");
  }
}

std::vector<core::TopicInfo> Runtime::list_topics() const
{
  auto & i = *this->impl_;
  std::lock_guard<std::mutex> lock(i.control_mutex);
  this->require_running();

  std::vector<core::TopicInfo> topics;
  for (auto & [name, types] : i.node->get_topic_names_and_types()) {
    topics.push_back({name, types});
  }
  return topics;
}

std::uint32_t Runtime::subscribe_odometry(
  const core::SubscriptionSpec & spec, OdometryHandler handler)
{
  auto & i = *this->impl_;
  std::lock_guard<std::mutex> lock(i.control_mutex);
  this->require_running();
  if (!handler) {
    throw Error(ErrorCode::INVALID_ARGUMENT, "the handler is empty");
  }
  if (spec.topic.empty()) {
    throw Error(ErrorCode::INVALID_ARGUMENT, "the topic name is empty");
  }
  if (i.subscription) {
    throw Error(ErrorCode::INVALID_STATE, "only one subscription at a time is supported");
  }

  const auto state = std::make_shared<SubscriptionState>(
    i.last_subscription_id + 1, spec.source_clock, std::move(handler));

  // The callbacks own the state, never the subscription: that would be a reference cycle.
  rclcpp::SubscriptionOptions options;
  options.event_callbacks.matched_callback = [state](rclcpp::MatchedInfo & info) {
    state->on_matched(info.current_count);
  };
  options.event_callbacks.incompatible_qos_callback =
    [state](rclcpp::QOSRequestedIncompatibleQoSInfo & info) {
      state->on_incompatible_qos(static_cast<std::uint64_t>(info.total_count));
    };
  i.subscription = i.node->create_subscription<nav_msgs::msg::Odometry>(
    spec.topic, to_qos(spec.qos),
    [state](nav_msgs::msg::Odometry::ConstSharedPtr message) { state->on_message(*message); },
    options);

  i.last_subscription_id = state->id();
  std::lock_guard<std::mutex> diagnostics_lock(i.diagnostics_mutex);
  i.subscription_state = state;
  return state->id();
}

void Runtime::unsubscribe(std::uint32_t id)
{
  auto & i = *this->impl_;
  std::lock_guard<std::mutex> lock(i.control_mutex);
  this->require_running();
  if (!i.subscription || i.subscription_state->id() != id) {
    throw Error(ErrorCode::NOT_FOUND, "no subscription with ID " + std::to_string(id));
  }
  i.subscription_state->close();
  i.subscription.reset();
}

core::Diagnostics Runtime::diagnostics() const
{
  auto & i = *this->impl_;
  std::lock_guard<std::mutex> lock(i.diagnostics_mutex);
  core::Diagnostics result = i.diagnostics;
  if (i.subscription_state) {
    i.subscription_state->write_to(result);
  }
  return result;
}

Runtime::Impl & Runtime::impl()
{
  return *this->impl_;
}
}  // namespace rais::runtime

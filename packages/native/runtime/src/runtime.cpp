#include "rois/runtime/runtime.hpp"

#include <rclcpp/rclcpp.hpp>
#include <stdexcept>
#include <string>
#include <thread>

#include "runtime_impl.hpp"

namespace rois::runtime
{
Runtime::Runtime(const RuntimeOptions & options) : impl_(std::make_unique<Impl>(options)) {}
Runtime::~Runtime()
{
  this->stop();
}

void Runtime::start()
{
  auto & i = *this->impl_;

  // Outside the try block: its catch would tear down the executor that is still running.
  if (i.executor) {
    throw std::logic_error("Runtime is already started");
  }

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
    i.closing = false;
    i.set_state(core::RuntimeState::RUNNING);
    this->spin();
  } catch (...) {
    this->teardown();
    i.set_state(core::RuntimeState::STOPPED);
    throw;
  }
}

void Runtime::spin()
{
  auto & i = *this->impl_;
  const rclcpp::Logger logger = i.node->get_logger();

  // An exception that escapes a std::thread ends the process, so the thread catches it here.
  i.spin_thread = std::thread([this, logger] {
    std::string error = "spin ended unexpectedly";
    try {
      this->impl_->executor->spin();
    } catch (const std::exception & e) {
      RCLCPP_ERROR(logger, "executor stopped by an exception: %s", e.what());
      error = e.what();
    } catch (...) {
      RCLCPP_ERROR(logger, "executor stopped by an unknown exception");
      error = "unknown exception";
    }

    if (!this->impl_->closing) {
      this->impl_->set_state(core::RuntimeState::FAILED, error);
    }
  });
}

void Runtime::stop()
{
  auto & i = *this->impl_;
  i.closing = true;
  if (i.context) {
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
  auto & i = *impl_;
  i.executor.reset();
  i.node.reset();
  if (i.context && i.context->is_valid()) {
    i.context->shutdown("Runtime teardown");
  }
  i.context.reset();
}

Runtime::Impl & Runtime::impl()
{
  return *this->impl_;
}

core::Diagnostics Runtime::diagnostics() const
{
  std::lock_guard<std::mutex> lock(this->impl_->diagnostics_mutex);
  return this->impl_->diagnostics;
}
}  // namespace rois::runtime

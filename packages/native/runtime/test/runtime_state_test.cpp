#include <gtest/gtest.h>

#include <chrono>
#include <cstdlib>
#include <mutex>
#include <stdexcept>
#include <string>
#include <vector>

#include "rais/core/diagnostics.hpp"
#include "rais/runtime/runtime.hpp"
#include "runtime_impl.hpp"
#include "test_support.hpp"

using namespace std::chrono_literals;
using rais::core::RuntimeState;
using rais::runtime::Runtime;
using rais::runtime::RuntimeOptions;
using test_support::Watchdog;

namespace
{
RuntimeOptions options(const std::string & node_name = "rais_state_test")
{
  return RuntimeOptions(test_support::DOMAIN_ID, node_name);
}

bool becomes_failed(const Runtime & runtime)
{
  return test_support::wait_until(
    [&runtime] { return runtime.diagnostics().state == RuntimeState::FAILED; }, 5s);
}
}  // namespace

TEST(RuntimeState, FollowsStartAndStop)
{
  Watchdog watchdog(10s);
  Runtime runtime(options());
  EXPECT_EQ(runtime.diagnostics().state, RuntimeState::STOPPED);
  runtime.start();
  EXPECT_EQ(runtime.diagnostics().state, RuntimeState::RUNNING);
  runtime.stop();
  EXPECT_EQ(runtime.diagnostics().state, RuntimeState::STOPPED);
  EXPECT_EQ(runtime.diagnostics().last_error, "");
}

// The environment names another domain on purpose: only the option may count.
TEST(RuntimeState, UsesDomainFromOptions)
{
  Watchdog watchdog(20s);
  setenv("ROS_DOMAIN_ID", "78", 1);
  Runtime runtime(options());
  runtime.start();
  EXPECT_TRUE(test_support::answers_requests("rais_state_test", test_support::DOMAIN_ID));
}

TEST(RuntimeState, FailedStartAllowsNewRuntime)
{
  Watchdog watchdog(20s);
  {
    Runtime runtime(options("not a valid name"));
    EXPECT_ANY_THROW(runtime.start());
    EXPECT_NE(runtime.diagnostics().state, RuntimeState::RUNNING);
    EXPECT_NO_THROW(runtime.stop());
  }
  Runtime runtime(options());
  ASSERT_NO_THROW(runtime.start());
  EXPECT_EQ(runtime.diagnostics().state, RuntimeState::RUNNING);
}

// An exception that leaves a std::thread would end the whole Node process.
TEST(RuntimeState, CallbackExceptionMovesToFailed)
{
  Watchdog watchdog(10s);
  Runtime runtime(options());
  runtime.start();
  const auto timer = runtime.impl().node->create_wall_timer(
    1ms, [] { throw std::runtime_error("thrown by the test timer"); });

  EXPECT_TRUE(becomes_failed(runtime));
  EXPECT_NE(runtime.diagnostics().last_error.find("thrown by the test timer"), std::string::npos);
  EXPECT_NO_THROW(runtime.stop());
  EXPECT_EQ(runtime.diagnostics().state, RuntimeState::STOPPED);
  EXPECT_NE(runtime.diagnostics().last_error, "") << "stop() must keep the cause";
}

TEST(RuntimeState, SpinEndWithoutStopMovesToFailed)
{
  Watchdog watchdog(10s);
  Runtime runtime(options());
  runtime.start();
  runtime.impl().context->shutdown("closed by the test");

  EXPECT_TRUE(becomes_failed(runtime));
  EXPECT_NE(runtime.diagnostics().last_error, "");
  EXPECT_NO_THROW(runtime.stop());
}

TEST(RuntimeState, StoppedRuntimeCannotStartAgain)
{
  Watchdog watchdog(10s);
  Runtime runtime(options());
  runtime.start();
  runtime.stop();
  EXPECT_THROW(runtime.start(), rais::core::Error);
  EXPECT_EQ(runtime.diagnostics().state, RuntimeState::STOPPED);
}

TEST(RuntimeState, DomainOutOfRangeIsAnInvalidArgument)
{
  Runtime runtime(RuntimeOptions(233, "rais_state_test"));
  try {
    runtime.start();
    FAIL() << "domain 233 was accepted";
  } catch (const rais::core::Error & e) {
    EXPECT_EQ(e.code(), rais::core::ErrorCode::INVALID_ARGUMENT);
  }
}

// The binding tells JavaScript about a failure through this handler.
TEST(RuntimeState, FailureHandlerRunsOnceAndOnlyOnFailure)
{
  Watchdog watchdog(10s);
  std::mutex mutex;
  std::vector<std::string> reasons;
  RuntimeOptions with_handler = options();
  with_handler.on_failure = [&](const std::string & reason) {
    std::lock_guard<std::mutex> lock(mutex);
    reasons.push_back(reason);
  };
  const auto count = [&] {
    std::lock_guard<std::mutex> lock(mutex);
    return reasons.size();
  };

  {
    Runtime runtime(with_handler);
    runtime.start();
    runtime.stop();
    EXPECT_EQ(count(), 0u) << "stop() is not a failure";
  }
  Runtime runtime(with_handler);
  runtime.start();
  runtime.impl().context->shutdown("closed by the test");
  EXPECT_TRUE(test_support::wait_until([&] { return count() == 1; }, 5s));
  runtime.stop();
  EXPECT_EQ(count(), 1u);
  EXPECT_EQ(reasons.at(0), runtime.diagnostics().last_error);
}

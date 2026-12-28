// Needs RuntimeOptions, Runtime::diagnostics() and src/runtime_impl.hpp.
// Enable it in runtime/CMakeLists.txt when they exist.
#include <gtest/gtest.h>

#include <chrono>
#include <cstdlib>
#include <stdexcept>
#include <string>

#include "rois/core/diagnostics/diagnostics.hpp"
#include "rois/runtime/runtime.hpp"
#include "runtime_impl.hpp"
#include "test_support.hpp"

using namespace std::chrono_literals;
using rois::core::RuntimeState;
using rois::runtime::Runtime;
using rois::runtime::RuntimeOptions;
using test_support::Watchdog;

namespace
{
RuntimeOptions options()
{
  return {.domain_id = test_support::DOMAIN_ID, .node_name = "rois_state_test"};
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
  EXPECT_TRUE(test_support::answers_requests("rois_state_test", test_support::DOMAIN_ID));
}

TEST(RuntimeState, FailedStartAllowsNewRuntime)
{
  Watchdog watchdog(20s);
  {
    RuntimeOptions invalid = options();
    invalid.node_name = "not a valid name";
    Runtime runtime(invalid);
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

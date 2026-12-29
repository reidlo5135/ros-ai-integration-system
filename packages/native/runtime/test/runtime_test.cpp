#include "rois/runtime/runtime.hpp"

#include <gtest/gtest.h>

#include <chrono>
#include <cstdlib>
#include <string>

#include "test_support.hpp"

using namespace std::chrono_literals;
using rois::runtime::Runtime;
using rois::runtime::RuntimeOptions;
using test_support::Watchdog;

namespace
{
Runtime make_runtime()
{
  return Runtime(RuntimeOptions(test_support::DOMAIN_ID, "rois_sdk"));
}

class RuntimeTest : public testing::Test
{
protected:
  // Protects the domain of a real robot if Runtime ignores its domain option.
  static void SetUpTestSuite()
  {
    setenv("ROS_DOMAIN_ID", std::to_string(test_support::DOMAIN_ID).c_str(), 1);
  }
};
}  // namespace

// stop() right after start() often runs before the executor enters spin().
TEST_F(RuntimeTest, ThreadStartStopRepeat)
{
  const auto cycle = [] {
    Watchdog watchdog(10s);
    Runtime runtime = make_runtime();
    runtime.start();
    runtime.stop();
  };

  cycle();  // The first run creates threads that ROS keeps for the life of the process.
  const auto before = test_support::thread_count();
  for (int n = 0; n < 100; ++n) {
    SCOPED_TRACE(n);
    ASSERT_NO_THROW(cycle());
  }
  // A joined thread can stay in /proc for a moment, so only a count that stays high is a leak.
  EXPECT_TRUE(
    test_support::wait_until([before] { return test_support::thread_count() <= before; }, 2s))
    << "threads before: " << before << ", now: " << test_support::thread_count();
}

TEST_F(RuntimeTest, StopIsIdempotent)
{
  Watchdog watchdog(10s);
  Runtime runtime = make_runtime();
  EXPECT_NO_THROW(runtime.stop());  // before start()
  runtime.start();
  EXPECT_NO_THROW(runtime.stop());
  EXPECT_NO_THROW(runtime.stop());
}

TEST_F(RuntimeTest, DestructorStopsRunningRuntime)
{
  Watchdog watchdog(10s);
  Runtime runtime = make_runtime();
  runtime.start();
}

TEST_F(RuntimeTest, ExecutorHandlesRequests)
{
  Watchdog watchdog(20s);
  Runtime runtime = make_runtime();
  runtime.start();
  EXPECT_TRUE(test_support::answers_requests("rois_sdk", test_support::DOMAIN_ID))
    << "no answer: is the executor spinning?";
}

// Replacing an executor that is still spinning is undefined behaviour, so start() must refuse.
TEST_F(RuntimeTest, SecondStartIsRejected)
{
  Watchdog watchdog(20s);
  Runtime runtime = make_runtime();
  runtime.start();
  EXPECT_ANY_THROW(runtime.start());
  EXPECT_TRUE(test_support::answers_requests("rois_sdk", test_support::DOMAIN_ID))
    << "the rejected start() must leave the running executor alone";
}

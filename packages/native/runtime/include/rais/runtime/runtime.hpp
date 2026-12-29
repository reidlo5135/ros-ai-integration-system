#ifndef RAIS__RUNTIME__RUNTIME_HPP_
#define RAIS__RUNTIME__RUNTIME_HPP_

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "rais/core/diagnostics.hpp"
#include "rais/core/types.hpp"

namespace rais::runtime
{
struct RuntimeOptions
{
  std::size_t domain_id;  // ROS_DOMAIN_ID is never used in its place
  std::string node_name;
  // Called once on the executor thread when it ends without stop(), after the state is FAILED.
  std::function<void(const std::string & reason)> on_failure{};
};

// One ROS context, node and executor thread. The functions may be called from any thread except
// from inside on_failure or an OdometryHandler: those run on the executor thread, which stop() and
// unsubscribe() wait for.
class Runtime
{
public:
  // Runs on the executor thread. An exception that leaves it moves the runtime to FAILED.
  using OdometryHandler = std::function<void(core::OdometrySample)>;

  explicit Runtime(const RuntimeOptions & options);
  ~Runtime();
  Runtime(const Runtime &) = delete;
  Runtime & operator=(const Runtime &) = delete;

  // Works once per object. After stop() or a failed start(), create a new Runtime.
  void start();
  void stop() noexcept;

  // Empty or incomplete until discovery has run.
  std::vector<core::TopicInfo> list_topics() const;

  // Returns an ID greater than 0. Succeeds without a publisher. One subscription at a time.
  std::uint32_t subscribe_odometry(const core::SubscriptionSpec & spec, OdometryHandler handler);
  // The handler does not run any more once this returns.
  void unsubscribe(std::uint32_t id);

  core::Diagnostics diagnostics() const;

  struct Impl;
  Impl & impl();

private:
  std::unique_ptr<Impl> impl_;
  void spin();
  void teardown();
  void require_running() const;
};
}  // namespace rais::runtime

#endif  // RAIS__RUNTIME__RUNTIME_HPP_

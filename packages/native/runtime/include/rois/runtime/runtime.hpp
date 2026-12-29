#ifndef ROIS__RUNTIME__RUNTIME_HPP_
#define ROIS__RUNTIME__RUNTIME_HPP_

#include <cstddef>
#include <memory>
#include <string>

#include "rois/core/diagnostics/diagnostics.hpp"

namespace rois::runtime
{
struct RuntimeOptions
{
  std::size_t domain_id;
  std::string node_name;
};

class Runtime
{
public:
  explicit Runtime(const RuntimeOptions & options);
  ~Runtime();
  Runtime(const Runtime &) = delete;
  Runtime & operator=(const Runtime &) = delete;

  void start();
  void stop();

  struct Impl;
  Impl & impl();

  rois::core::Diagnostics diagnostics() const;

private:
  std::unique_ptr<Impl> impl_;
  void spin();
  void teardown();
};
}  // namespace rois::runtime

#endif  // ROIS__RUNTIME__RUNTIME_HPP_

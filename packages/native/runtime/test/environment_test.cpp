#include "rois/runtime/environment.hpp"

#include <gtest/gtest.h>

TEST(Environment, ReportsRmwImplementation)
{
  EXPECT_EQ(rois::runtime::rmw_implementation().rfind("rmw_", 0), 0u);
}

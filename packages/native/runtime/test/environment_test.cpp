#include "rais/runtime/environment.hpp"

#include <gtest/gtest.h>

TEST(Environment, ReportsRmwImplementation)
{
  EXPECT_EQ(rais::runtime::rmw_implementation().rfind("rmw_", 0), 0u);
}

#include "rais/analytics/scan_evidence.hpp"

#include <gtest/gtest.h>

#include <cmath>

#include "test_world.hpp"

using rais::analytics::GridMap;
using rais::analytics::make_pose;
using rais::analytics::measure;
using test_world::DEGREE;

namespace
{
const auto POSE = make_pose(7.0, 6.0, 0.4);
}

TEST(ScanEvidence, TheTruePoseFits)
{
  const auto world = test_world::draw(test_world::BOXES);
  const auto evidence = measure(GridMap(world), test_world::look(world, POSE), POSE);
  EXPECT_GT(evidence.valid, 0.6);  // the sensor sees 8 m, and the hall is larger
  EXPECT_GT(evidence.fit, 0.98);
  EXPECT_LT(evidence.residual, 0.05);
  EXPECT_LT(evidence.match_offset, 0.08);
  EXPECT_LT(evidence.unexplained, 0.02);
}

TEST(ScanEvidence, FindsHowFarThePoseIsOff)
{
  const auto world = test_world::draw(test_world::BOXES);
  const GridMap map(world);
  const auto scan = test_world::look(world, POSE);
  const auto evidence = measure(map, scan, make_pose(7.6, 5.2, 0.4 + 6.0 * DEGREE));
  EXPECT_NEAR(evidence.match_offset, 1.0, 0.08);
  EXPECT_NEAR(evidence.match_yaw, 6.0 * DEGREE, 1.0 * DEGREE);
  EXPECT_GT(evidence.match_fit, 0.9);
  EXPECT_GT(evidence.match_gain(), 0.3);
  EXPECT_GT(evidence.residual, 0.2);
}

TEST(ScanEvidence, SeesWhatIsNewAndWhatIsGone)
{
  auto more = test_world::BOXES;
  more.push_back({7.8, 6.8, 0.6, 0.6});
  const auto known = test_world::draw(test_world::BOXES);
  const auto fuller = test_world::draw(more);
  EXPECT_GT(measure(GridMap(known), test_world::look(fuller, POSE), POSE).unexplained, 0.08);
  EXPECT_GT(measure(GridMap(fuller), test_world::look(known, POSE), POSE).unexplained, 0.08);
}

// The map frame is rarely that of the grid.
TEST(ScanEvidence, DoesNotDependOnTheOrigin)
{
  auto world = test_world::draw(test_world::BOXES);
  const auto scan = test_world::look(world, POSE);
  const auto off = make_pose(7.3, 6.1, 0.4);
  const auto expected = measure(GridMap(world), scan, off);
  world.origin = make_pose(-4.0, 11.0, 2.0);
  const auto evidence = measure(GridMap(world), scan, world.origin * off);
  EXPECT_NEAR(evidence.fit, expected.fit, 0.02);
  EXPECT_NEAR(evidence.match_offset, expected.match_offset, 0.06);
}

TEST(ScanEvidence, IgnoresBeamsWithoutAReturn)
{
  const auto world = test_world::draw(test_world::BOXES);
  const GridMap map(world);
  auto scan = test_world::look(world, POSE);
  const float invalid[] = {NAN, INFINITY, -INFINITY, 0.0f, 0.1f, 8.0f, 100.0f};
  for (std::size_t i = 0; i < 60; ++i) {
    scan.ranges[i] = invalid[i % std::size(invalid)];
  }
  const auto half = measure(map, scan, POSE);
  EXPECT_LE(half.valid, 0.5);
  EXPECT_GT(half.fit, 0.98);
  scan.ranges.assign(120, NAN);
  EXPECT_EQ(measure(map, scan, POSE).valid, 0.0);
  scan.ranges.clear();
  EXPECT_EQ(measure(map, scan, POSE).valid, 0.0);
}

// Thinning out the search must not change what is found.
TEST(ScanEvidence, ALongScanGivesTheSameAnswer)
{
  const auto world = test_world::draw(test_world::BOXES);
  const GridMap map(world);
  auto scan = test_world::look(world, POSE);
  rais::analytics::LaserScan dense = scan;
  dense.angle_increment /= 9.0;
  dense.ranges.clear();
  for (int i = 0; i < 1080; ++i) {
    const double heading = 0.4 + dense.angle_min + i * dense.angle_increment;
    const double range = map.cast(POSE.translation(), heading, 8.0);
    dense.ranges.push_back(static_cast<float>(range < 8.0 ? range : INFINITY));
  }
  const auto off = make_pose(7.5, 6.0, 0.4);
  const auto evidence = measure(map, dense, off);
  EXPECT_NEAR(evidence.match_offset, 0.5, 0.08);
  EXPECT_NEAR(evidence.fit, measure(map, scan, off).fit, 0.05);
}

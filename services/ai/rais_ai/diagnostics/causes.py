# In the order of cause and effect: without sensors localization fails, and without localization
# everything behind it. Rules that are equally strong are decided by this order.
CAUSES = (
    "SENSOR_TF_FAULT",
    "LOCALIZATION_DRIFT",
    "KINEMATICS_LIMIT",
    "COSTMAP_INFLATION",
    "PLANNER_OSCILLATION",
)

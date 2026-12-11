"""Screening thresholds, in metres. Every number here is an INDICATIVE screening distance, not a legal width.

Sources the numbers lean on (check current law before relying on anything):
- Riparian land: EMCA (Water Quality) Regulations 2006 and Wetlands Regulations 2009 give 6-30 m measured
  from the highest water mark. The Agriculture Act gives 2-30 m. Different laws differ.
- Power: KETRACO describes cross-country corridors of about 30-46 m and roadside lines of about 8-13 m,
  stating these are averages and not limits.
- Roads, railway, coast: no single figure was verified, so these are cautious screening distances that
  only prompt you to ask the road/rail/shoreline authority for the real, gazetted width.
Change a value here and every result follows.
"""

# severity thresholds: distance (m) at or below which the severity applies
WATER_LINE = {"high": 6, "review": 30, "info": 100}
# approximate half-width of the water body, subtracted so the distance is closer to "from the bank"
WATER_ALLOWANCE = {"river": 10.0, "stream": 3.0, "canal": 3.0, "drain": 1.0}
WATER_AREA = {"high": 6, "review": 30, "info": 100}
WETLAND = {"high": 0, "review": 30, "info": 100}
PROTECTED = {"high": 0, "review": 100}
FOREST = {"review": 0, "info": 50}
ROAD_SCREEN = {"motorway": 35, "trunk": 30, "primary": 25, "secondary": 20, "tertiary": 15}  # "review" distance; high = half
POWER_LINE = {"high": 15, "review": 25, "info": 50}
POWER_MINOR = {"high": 4, "review": 8, "info": 15}
RAIL = {"high": 10, "review": 30, "info": 60}
AERO = {"high": 0, "review": 500}
COAST = {"high": 6, "review": 60, "info": 150}

SLOPE_PCT = {"high": 50, "review": 30, "info": 15}
FLOOD_HEIGHT_M = {"review": 3.0, "info": 5.0}
FLOOD_MAX_DISTANCE_M = 300

SEARCH_MARGIN_M = 800
GRID_STEP_M = 90

# (category, label shown in "what was checked", distance searched in metres or None)
CHECKS = [
    ("water", "Rivers & streams", 100),
    ("waterbody", "Lakes, ponds & dams", 100),
    ("wetland", "Wetlands", 100),
    ("protected", "Parks & reserves", 100),
    ("forest", "Forests & woodland", 50),
    ("road", "Major roads", 50),
    ("power", "Power lines", 50),
    ("rail", "Railway", 60),
    ("aero", "Airfields", 500),
    ("coast", "Ocean shore", 150),
    ("slope", "Steep ground", None),
    ("flood", "Low ground near water", None),
]

DISCLAIMER = (
    "PlotScout screens public map data (OpenStreetMap and a ~90 m elevation model). Maps can be incomplete or out of date, "
    "boundaries are approximate, and distances are estimates. It does not show who owns a plot or whether a title is genuine. "
    "It is not legal, survey or engineering advice. Always do an official search, use a licensed surveyor and an advocate."
)

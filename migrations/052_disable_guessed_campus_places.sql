-- Migration 052: switch off the campus places seeded by migration 042.
--
-- The positions in 042 were never surveyed and are far from the real
-- buildings: 042 puts Hilla Limann Hall about 1.8 km north of the real hall
-- and Commonwealth Hall about 700 m east of it. Spots near those wrong points
-- got the wrong name, and spots at the real halls got none.
--
-- Place names now come from the OpenStreetMap catalogue bundled with the
-- backend (data/places/*.json, refreshed with `npm run places:fetch`).
-- hotspot_places is still read, so a missing place can be added by hand with
-- its real position and a radius in metres.
--
-- Only rows that still have the exact 042 name AND position are switched off,
-- so anything entered or corrected by hand since then is left alone.
-- Safe to run more than once.

BEGIN;

UPDATE hotspot_places p
   SET is_active = FALSE
  FROM (VALUES
    ('Balme Library', 5.651860, -0.186520),
    ('JQB (Jubilee Hall Quadrangle Block)', 5.651220, -0.184630),
    ('Night Market', 5.650120, -0.186980),
    ('Bush Canteen', 5.648950, -0.187420),
    ('Commonwealth Hall', 5.649420, -0.186060),
    ('Mensah Sarbah Hall', 5.648560, -0.184910),
    ('Legon Hall', 5.650780, -0.183840),
    ('Akuafo Hall', 5.651020, -0.182720),
    ('Volta Hall', 5.652010, -0.181910),
    ('Hilla Limann Hall', 5.653060, -0.180740),
    ('Jean Nelson Hall', 5.653380, -0.179960),
    ('Elizabeth Sey Hall', 5.652820, -0.180260),
    ('Pentagon Hostel', 5.651630, -0.181040),
    ('Evandy Hostel', 5.647820, -0.189240),
    ('TF Hostel', 5.646980, -0.188320),
    ('Diaspora Halls', 5.654120, -0.179120),
    ('University Hospital', 5.651350, -0.187940),
    ('UG Medical Centre', 5.651010, -0.188530),
    ('Great Hall', 5.651980, -0.184960),
    ('School of Engineering Sciences', 5.652710, -0.185420),
    ('Department of Computer Engineering', 5.652980, -0.185610),
    ('Department of Computer Science', 5.652860, -0.185120),
    ('School of Physical and Mathematical Sciences', 5.653220, -0.184420),
    ('School of Biological Sciences', 5.654010, -0.186020),
    ('School of Pharmacy', 5.654580, -0.183980),
    ('School of Law', 5.652420, -0.183120),
    ('Business School', 5.651740, -0.182120),
    ('Graduate School', 5.652610, -0.183780),
    ('Noguchi Memorial Institute', 5.654420, -0.188420),
    ('Central Cafeteria (CC)', 5.651260, -0.185920),
    ('Banking Square', 5.651120, -0.181520),
    ('Okponglo', 5.650030, -0.180040),
    ('Athletic Oval', 5.652160, -0.187120),
    ('University Sports Stadium', 5.652640, -0.187780),
    ('Department of Geography', 5.653340, -0.184960),
    ('Department of Statistics', 5.653080, -0.184020),
    ('Department of Mathematics', 5.653220, -0.184240),
    ('Department of Physics', 5.653560, -0.184520),
    ('Department of Chemistry', 5.653840, -0.184760),
    ('Institute of Statistical, Social and Economic Research (ISSER)', 5.654260, -0.183440),
    ('Main Gate', 5.649360, -0.187020),
    ('Legon Police Station', 5.649980, -0.186620),
    ('University Guest Centre', 5.650560, -0.186260),
    ('Fire Station', 5.650180, -0.186420),
    ('Night Bus Stop', 5.650420, -0.185520),
    ('Main Bus Terminal', 5.651020, -0.186720),
    ('SRC Office', 5.651460, -0.184220),
    ('Student Affairs Directorate', 5.651680, -0.184380)
  ) AS s(name, latitude, longitude)
 WHERE p.name = s.name
   AND ABS(p.latitude - s.latitude) < 0.0000005
   AND ABS(p.longitude - s.longitude) < 0.0000005;

COMMIT;

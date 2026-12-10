-- One-off 2026-12-15: fill the Mission lists (Settings -> Mission lists) with the dropdown values of the admins' Mission List
-- workbook (the "System & Sub-System" and "Mission detail category" sheets). Run once in the Supabase SQL Editor (it is not in
-- schema.sql: a new database starts with empty lists; safe to re-run: a value already in a list is left as it is, and nothing is changed or removed). Needs
-- migration-2026-12-10-mission-admin.sql first (the Management fee and Rate profile lists).
--
-- What goes in (the workbook's text, with the typos fixed, as the user chose on 10 Dec 2026):
--   * System / Sub-system: 11 systems and 69 sub-systems, each under its system, plus N/A. The workbook has two systems named
--     "Suspension and Steering" (numbered 10 and 11); they are one system here, "10. Suspension and Steering", and its
--     sub-systems keep their own numbers.
--   * Mission type: 23 values; the usual one ("INSPECTION - corrective sorting ...") stays first. "lazer" -> "laser".
--   * Type of operation: Sort, Rework, Sort & Rework, Other and Reflash (its own value, as the workbook lists it).
--   * Management fee: 7 values ("Management Free" -> "Management Fee"; "50RMB" -> "50 RMB"; N/A is not a value, leave it empty).
--   * Rate profile in ETRAQ: 16 values, with the stray spaces removed.
-- Values already in a list keep their place; the new ones are added after them. To undo, delete the rows you do not want in Settings.


-- system
insert into mission_lists (kind, value, parent, sort)
select v.kind, v.value, v.parent, v.sort + coalesce((select max(m.sort) from mission_lists m where m.kind = v.kind), 0) from (values
  ('system', '1. Body In White - ตัวถังรถก่อนการทำสี', '', 1),
  ('system', '2. Brakes - เบรค', '', 2),
  ('system', '3. Climate Control - การควบคุมสภาพอากาศ', '', 3),
  ('system', '4. Drivetrain - ระบบขับเคลื่อน', '', 4),
  ('system', '5. Electro Systems - ระบบไฟฟ้า', '', 5),
  ('system', '6. Exteriors - ภายนอก', '', 6),
  ('system', '7. Generic Parts - ชิ้นส่วนทั่วไป', '', 7),
  ('system', '8. Interiors - การตกแต่งภายใน', '', 8),
  ('system', '9. Powertrain - ระบบส่งกำลัง', '', 9),
  ('system', '10. Suspension and Steering - ระบบกันสะเทือนและพวงมาลัย', '', 10),
  ('system', '12. Unknown - ไม่ทราบ', '', 11),
  ('system', 'N/A', '', 12)
) as v(kind, value, parent, sort)
where not exists (select 1 from mission_lists m where m.kind = v.kind and m.parent = v.parent and m.value = v.value);

-- subsystem
insert into mission_lists (kind, value, parent, sort)
select v.kind, v.value, v.parent, v.sort + coalesce((select max(m.sort) from mission_lists m where m.kind = v.kind), 0) from (values
  ('subsystem', '1. BIW Doors - ตัวถังรถ (ประตู)', '1. Body In White - ตัวถังรถก่อนการทำสี', 1),
  ('subsystem', '1. BIW Rolling Chassis - ตัวถังรถ (ฐานล้อ)', '1. Body In White - ตัวถังรถก่อนการทำสี', 2),
  ('subsystem', '1. BIW Roof - ตัวถังรถ (หลังคา)', '1. Body In White - ตัวถังรถก่อนการทำสี', 3),
  ('subsystem', '1. BIW Side (Pillars) - ตัวถังรถ (ด้านเสา A,B)', '1. Body In White - ตัวถังรถก่อนการทำสี', 4),
  ('subsystem', '2. ABS System - ระบบ ABS', '2. Brakes - เบรค', 5),
  ('subsystem', '2. Brake Line System - ระบบสายเบรค', '2. Brakes - เบรค', 6),
  ('subsystem', '2. Front Brakes System - ระบบเบรคหน้า', '2. Brakes - เบรค', 7),
  ('subsystem', '2. Hand Brake System - ระบบเบรคมือ', '2. Brakes - เบรค', 8),
  ('subsystem', '2. Master Cylinder and Pumps - กระบอกสูบหลักและปั๊ม', '2. Brakes - เบรค', 9),
  ('subsystem', '2. Rear Brakes System - ระบบเบรคหลัง', '2. Brakes - เบรค', 10),
  ('subsystem', '3. Air Conditioning System>AC Lines - ระบบปรับอากาศ  (สายไฟ AC)', '3. Climate Control - การควบคุมสภาพอากาศ', 11),
  ('subsystem', '3. Air Conditioning System>Compressor - ระบบปรับอากาศ (คอมเพรสเซอร์)', '3. Climate Control - การควบคุมสภาพอากาศ', 12),
  ('subsystem', '3. Air Conditioning System>Condenser - ระบบปรับอากาศ  (คอนเดนเซอร์)', '3. Climate Control - การควบคุมสภาพอากาศ', 13),
  ('subsystem', '3. Air Conditioning System>Valves - ระบบปรับอากาศ (วาล์ว)', '3. Climate Control - การควบคุมสภาพอากาศ', 14),
  ('subsystem', '3. Air System (Filters,Ducts,Sensors,etc.) - ระบบอากาศ (ตัวกรอง,ท่อส่ง,เซ็นเซอร์,ฯลฯ)', '3. Climate Control - การควบคุมสภาพอากาศ', 15),
  ('subsystem', '3. Heating System - ระบบทำความร้อน', '3. Climate Control - การควบคุมสภาพอากาศ', 16),
  ('subsystem', '4. Clutch System - ระบบคลัตช์', '4. Drivetrain - ระบบขับเคลื่อน', 17),
  ('subsystem', '4. Drive Shaft and Differential - เพลาขับและเฟืองท้าย', '4. Drivetrain - ระบบขับเคลื่อน', 18),
  ('subsystem', '4. Gearbox (Manual or Automatic) - เกียร์ธรรมดาหรืออัตโนมัติ', '4. Drivetrain - ระบบขับเคลื่อน', 19),
  ('subsystem', '4. Other Transmission Mechanisms and Systems - กลไกและระบบส่งกำลังอื่น ๆ', '4. Drivetrain - ระบบขับเคลื่อน', 20),
  ('subsystem', '4. Rear Shaft and Differential - เพลาหลังและเฟืองท้าย', '4. Drivetrain - ระบบขับเคลื่อน', 21),
  ('subsystem', '5. Alternator System - ระบบไดชาร์จ', '5. Electro Systems - ระบบไฟฟ้า', 22),
  ('subsystem', '5. Audio,Phone,GPS and Internet - เสียง,โทรศัพท์,GPS และอินเตอร์เน็ต', '5. Electro Systems - ระบบไฟฟ้า', 23),
  ('subsystem', '5. Driving Aid (Park or Lane Assist,Distance Control,Blind Spot,etc.) - ระบบช่วยเหลือการขับขี่ (ระบบช่วยจอดหรือช่วยขับในเลน, ระบบควบคุมระยะห่าง, ระบบช่วยเตือนจุดบอด ฯลฯ)', '5. Electro Systems - ระบบไฟฟ้า', 24),
  ('subsystem', '5. ECUs (Electronic Control Units) - ECU (หน่วยควบคุมอิเล็กทรอนิกส์)', '5. Electro Systems - ระบบไฟฟ้า', 25),
  ('subsystem', '5. Fuses Box,Relay System and Battery - กล่องฟิวส์ ระบบรีเลย์ และแบตเตอรี่', '5. Electro Systems - ระบบไฟฟ้า', 26),
  ('subsystem', '5. Other Sensors and Electronics (Temperature,etc.) - เซ็นเซอร์และอุปกรณ์อิเล็กทรอนิกส์อื่นๆ (อุณหภูมิ ฯลฯ)', '5. Electro Systems - ระบบไฟฟ้า', 27),
  ('subsystem', '5. Other Wiring Accessories (Supports,Guides,etc.) - อุปกรณ์เดินสายอื่นๆ (ตัวรองรับ, ตัวนำ, ฯลฯ)', '5. Electro Systems - ระบบไฟฟ้า', 28),
  ('subsystem', '5. Wire Harnesses and Connectors - สายรัดและขั้วต่อ', '5. Electro Systems - ระบบไฟฟ้า', 29),
  ('subsystem', '6. Bumpers and Fenders - กันชนและบังโคลน', '6. Exteriors - ภายนอก', 30),
  ('subsystem', '6. Doors,Tailgate and (Sun)Roof>Interior Panels - ประตู ฝาท้าย และซันรูฟ  (แผงภายใน)', '6. Exteriors - ภายนอก', 31),
  ('subsystem', '6. Doors,Tailgate and (Sun)Roof>Opening/Closing Mechanism - ประตู ฝาท้าย และซันรูฟ  (กลไกการเปิด/ปิด)', '6. Exteriors - ภายนอก', 32),
  ('subsystem', '6. Doors,Tailgate and (Sun)Roof>Other components - ประตู,ฝาท้ายรถและซันรูฟ  (ส่วนประกอบอื่นๆ)', '6. Exteriors - ภายนอก', 33),
  ('subsystem', '6. Doors,Tailgate and (Sun)Roof>Power and Controls - ประตู ฝาท้ายรถ และซันรูฟ  (ไฟฟ้าและระบบควบคุม)', '6. Exteriors - ภายนอก', 34),
  ('subsystem', '6. Doors,Tailgate and (Sun)Roof>Sealing System - ประตู ฝาท้าย และซันรูฟ  (ระบบปิดผนึก)', '6. Exteriors - ภายนอก', 35),
  ('subsystem', '6. Doors,Tailgate and (Sun)Roof>Window System and Glass - ประตู ฝาท้าย และซันรูฟ  (ระบบกระจกและกระจก)', '6. Exteriors - ภายนอก', 36),
  ('subsystem', '6. Headlight System - ระบบไฟหน้า', '6. Exteriors - ภายนอก', 37),
  ('subsystem', '6. Hood>Opening and Closing Mechanism - ฝากระโปรงหน้า (กลไกการเปิดและปิด)', '6. Exteriors - ภายนอก', 38),
  ('subsystem', '6. Hood>Other components - ฝากระโปรงหน้า (ส่วนประกอบอื่นๆ)', '6. Exteriors - ภายนอก', 39),
  ('subsystem', '6. Hood>Sealing System - ฝากระโปรง  (ระบบปิดผนึก)', '6. Exteriors - ภายนอก', 40),
  ('subsystem', '6. Other Exterior Components - ส่วนประกอบภายนอกอื่น ๆ', '6. Exteriors - ภายนอก', 41),
  ('subsystem', '6. Other Lights Systems - ระบบไฟอื่นๆ', '6. Exteriors - ภายนอก', 42),
  ('subsystem', '6. Rearlight System - ระบบไฟท้าย', '6. Exteriors - ภายนอก', 43),
  ('subsystem', '6. Windshield and Wipers System - ระบบกระจกหน้ารถและที่ปัดน้ำฝน', '6. Exteriors - ภายนอก', 44),
  ('subsystem', '7. Joining Components (Bolt,Clamp,Clip,Connector,Fastener,Joint,Stud,Screw,etc.) - ส่วนประกอบการเชื่อมต่อ (สลักเกลียว, แคลมป์, คลิป, ตัวเชื่อมต่อ, สลัก, ข้อต่อ, สตั๊ด, สกรู ฯลฯ)', '7. Generic Parts - ชิ้นส่วนทั่วไป', 45),
  ('subsystem', '8. Center Console - คอนโซลกลาง', '8. Interiors - การตกแต่งภายใน', 46),
  ('subsystem', '8. Driver and Front Passenger Seats - เบาะนั่งคนขับและผู้โดยสารด้านหน้า', '8. Interiors - การตกแต่งภายใน', 47),
  ('subsystem', '8. Instrument Panel - แผงหน้าปัดเครื่องมือ', '8. Interiors - การตกแต่งภายใน', 48),
  ('subsystem', '8. Middle and Rear Seats - เบาะกลางและเบาะหลัง', '8. Interiors - การตกแต่งภายใน', 49),
  ('subsystem', '8. Noise Insulation - การป้องกันเสียงรบกวน', '8. Interiors - การตกแต่งภายใน', 50),
  ('subsystem', '8. Other Accessories (Keys,Lighting,Mirror,etc.) - อุปกรณ์เสริมอื่นๆ (กุญแจ,ไฟ,กระจก,ฯลฯ)', '8. Interiors - การตกแต่งภายใน', 51),
  ('subsystem', '8. Pedals System - ระบบเหยียบ', '8. Interiors - การตกแต่งภายใน', 52),
  ('subsystem', '8. Safety Systems (Airbags,Seatbelts,Horn) - ระบบความปลอดภัย (ถุงลมนิรภัย,เข็มขัดนิรภัย,แตร)', '8. Interiors - การตกแต่งภายใน', 53),
  ('subsystem', '8. Trims Parts (Roof,Panels,Floor,etc.) - ชิ้นส่วนตกแต่ง (หลังคา, แผง, พื้น ฯลฯ)', '8. Interiors - การตกแต่งภายใน', 54),
  ('subsystem', '9. BEV Systems (Battery Electric Vehicle) - ระบบ BEV (ยานยนต์ไฟฟ้าแบบแบตเตอรี่)', '9. Powertrain - ระบบส่งกำลัง', 55),
  ('subsystem', '9. Cooling System - ระบบระบายความร้อน', '9. Powertrain - ระบบส่งกำลัง', 56),
  ('subsystem', '9. Exhaust System - ระบบไอเสีย', '9. Powertrain - ระบบส่งกำลัง', 57),
  ('subsystem', '9. Fuel System - ระบบเชื้อเพลิง', '9. Powertrain - ระบบส่งกำลัง', 58),
  ('subsystem', '9. HEV-PHEV Engine and Systems (Plugin-Hybrid Electric Vehicle) - เครื่องยนต์และระบบ HEV-PHEV (รถยนต์ไฟฟ้าปลั๊กอินไฮบริด)', '9. Powertrain - ระบบส่งกำลัง', 59),
  ('subsystem', '9. Internal Combustion Engine - เครื่องยนต์สันดาปภายใน', '9. Powertrain - ระบบส่งกำลัง', 60),
  ('subsystem', '10. Electric Power Steering System - ระบบพวงมาลัยพาวเวอร์ไฟฟ้า', '10. Suspension and Steering - ระบบกันสะเทือนและพวงมาลัย', 61),
  ('subsystem', '11. Steering Bar - แฮนด์บาร์', '10. Suspension and Steering - ระบบกันสะเทือนและพวงมาลัย', 62),
  ('subsystem', '11. Steering Shaft Assembly - ชุดเพลาพวงมาลัย', '10. Suspension and Steering - ระบบกันสะเทือนและพวงมาลัย', 63),
  ('subsystem', '11. Steering Wheel System - ระบบพวงมาลัย', '10. Suspension and Steering - ระบบกันสะเทือนและพวงมาลัย', 64),
  ('subsystem', '11. Suspension Front Axle - ช่วงล่างเพลาหน้า', '10. Suspension and Steering - ระบบกันสะเทือนและพวงมาลัย', 65),
  ('subsystem', '11. Suspension Rear Axle - ระบบกันสะเทือนเพลาหลัง', '10. Suspension and Steering - ระบบกันสะเทือนและพวงมาลัย', 66),
  ('subsystem', '11. Suspension Shocks Absorbers - โช๊คอัพช่วงล่าง', '10. Suspension and Steering - ระบบกันสะเทือนและพวงมาลัย', 67),
  ('subsystem', '11. Wheels and Tyres - ล้อและยาง', '10. Suspension and Steering - ระบบกันสะเทือนและพวงมาลัย', 68),
  ('subsystem', '12. Not categorized - ไม่จัดอยู่ในหมวดหมู่', '12. Unknown - ไม่ทราบ', 69),
  ('subsystem', 'N/A', 'N/A', 70)
) as v(kind, value, parent, sort)
where not exists (select 1 from mission_lists m where m.kind = v.kind and m.parent = v.parent and m.value = v.value);

-- mission_type
insert into mission_lists (kind, value, parent, sort)
select v.kind, v.value, v.parent, v.sort + coalesce((select max(m.sort) from mission_lists m where m.kind = v.kind), 0) from (values
  ('mission_type', 'INSPECTION - corrective sorting & basic rework / containment', '', 1),
  ('mission_type', 'AUDITING (Advanced services)', '', 2),
  ('mission_type', 'CONSULTING - Supplier Surveillance', '', 3),
  ('mission_type', 'CONSULTING (Advanced services)', '', 4),
  ('mission_type', 'INSPECTION - 2nd life batteries buy-back inspection', '', 5),
  ('mission_type', 'INSPECTION - automated optical inspection', '', 6),
  ('mission_type', 'INSPECTION - finished vehicle inspection, vehicle testing, test drive', '', 7),
  ('mission_type', 'INSPECTION - preventive inspection (incoming, firewall, line, final…)', '', 8),
  ('mission_type', 'INSPECTION - source inspection / pre-shipment inspection', '', 9),
  ('mission_type', 'METROLOGY & TECH SERVICES - 3D measurement, laser trackers, calibration, non-destructive/destructive testing , x-ray analysis…', '', 10),
  ('mission_type', 'PRE-ASSEMBLY & LOGISTICS - kitting, sequencing, repacking, logistics support…', '', 11),
  ('mission_type', 'PRE-ASSEMBLY & LOGISTICS - parts shipment', '', 12),
  ('mission_type', 'PRE-ASSEMBLY & LOGISTICS - vendor managed inventory (VMI)', '', 13),
  ('mission_type', 'RESIDENT ENGINEERING', '', 14),
  ('mission_type', 'TECHNICAL ANALYSIS & SUPPORT – root cause analysis, patch, debugging (Advanced services)', '', 15),
  ('mission_type', 'TECHNICAL RESOURCING - delivery assurance and supplier management', '', 16),
  ('mission_type', 'TECHNICAL RESOURCING - quality engineering, quality assurance, SQA support…', '', 17),
  ('mission_type', 'TECHNICAL REWORK - on COMPONENTS - mechanical, electrical, body…', '', 18),
  ('mission_type', 'TECHNICAL REWORK - on FINISHED VEHICLES - mechanical, electrical, body, painting, paint-less-dent removal…', '', 19),
  ('mission_type', 'TECHNICAL REWORK - software upgrade, reflash', '', 20),
  ('mission_type', 'TOOLING & MAINTENANCE', '', 21),
  ('mission_type', 'TRAINING (Advanced services)', '', 22),
  ('mission_type', 'TURNAROUND MANAGEMENT', '', 23)
) as v(kind, value, parent, sort)
where not exists (select 1 from mission_lists m where m.kind = v.kind and m.parent = v.parent and m.value = v.value);

-- operation
insert into mission_lists (kind, value, parent, sort)
select v.kind, v.value, v.parent, v.sort + coalesce((select max(m.sort) from mission_lists m where m.kind = v.kind), 0) from (values
  ('operation', 'Sort', '', 1),
  ('operation', 'Rework', '', 2),
  ('operation', 'Sort & Rework', '', 3),
  ('operation', 'Other', '', 4),
  ('operation', 'Reflash', '', 5)
) as v(kind, value, parent, sort)
where not exists (select 1 from mission_lists m where m.kind = v.kind and m.parent = v.parent and m.value = v.value);

-- management_fee
insert into mission_lists (kind, value, parent, sort)
select v.kind, v.value, v.parent, v.sort + coalesce((select max(m.sort) from mission_lists m where m.kind = v.kind), 0) from (values
  ('management_fee', 'Management Fee 1 hr./ Day (7.5 USD)', '', 1),
  ('management_fee', 'Management Fee 1 hr./ Day (250 THB)', '', 2),
  ('management_fee', 'Management Fee 1 hr./ Day (7 EUR)', '', 3),
  ('management_fee', 'Management Fee 1 hr./ Day (6.98 EUR)', '', 4),
  ('management_fee', 'Management Fee 1 hr./ Day (262.50 THB)', '', 5),
  ('management_fee', 'Management Fee 1 hr./ Day (309.75 THB)', '', 6),
  ('management_fee', 'Management Fee 1 hr./ Day (50 RMB)', '', 7)
) as v(kind, value, parent, sort)
where not exists (select 1 from mission_lists m where m.kind = v.kind and m.parent = v.parent and m.value = v.value);

-- rate_profile
insert into mission_lists (kind, value, parent, sort)
select v.kind, v.value, v.parent, v.sort + coalesce((select max(m.sort) from mission_lists m where m.kind = v.kind), 0) from (values
  ('rate_profile', 'SUPPLIER/OEM LOCAL', '', 1),
  ('rate_profile', 'SUPPLIER/OEM LOCAL_(Normal 8.5 hr.)', '', 2),
  ('rate_profile', 'SUPPLIER/OEM LOCAL_(No charge Overtime)', '', 3),
  ('rate_profile', 'THAILAND_Standard 2017', '', 4),
  ('rate_profile', 'ZF Thailand_1 (Normal 8 Hr.)', '', 5),
  ('rate_profile', 'ZF Thailand_1 (Normal 8.5 Hr.)', '', 6),
  ('rate_profile', 'STANDARD THAILAND (Night Shift 10%)_AAT (ONLY)', '', 7),
  ('rate_profile', 'STANDARD THAILAND (No Charge overtime)_AAT (ONLY)', '', 8),
  ('rate_profile', 'NO extra charge', '', 9),
  ('rate_profile', 'SUPPLIER LOCAL (Night shift premium)', '', 10),
  ('rate_profile', 'F-TECH', '', 11),
  ('rate_profile', 'Shin Ei', '', 12),
  ('rate_profile', 'SUPPLIER LOCAL (Overtime premium)', '', 13),
  ('rate_profile', '(VINFA) SUPPLIER OEM', '', 14),
  ('rate_profile', '(VINFA) RESVN not charge O.T.', '', 15),
  ('rate_profile', '(TRVN) SUPPLIER OEM', '', 16)
) as v(kind, value, parent, sort)
where not exists (select 1 from mission_lists m where m.kind = v.kind and m.parent = v.parent and m.value = v.value);

-- 0025: 종목의 과거 분할 이력을 security_splits에 채웠는지 (2026-12-25).
-- 맥 미니에서는 야후가 429를 줘서, Worker가 이력을 한 번 받아 두고 sec-sync가 DB에서 읽는다.
-- NULL이면 아직 모르는 것이라 sec-sync가 그 종목을 건너뛴다(분할을 모르고 저장하면 옛 EPS가 몇 배로 틀어진다).
ALTER TABLE securities ADD COLUMN splits_seeded_at TEXT;

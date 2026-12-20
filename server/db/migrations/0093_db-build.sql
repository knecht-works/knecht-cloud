ALTER TABLE `projects` ADD `db_build` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `db_empty_tables` text;--> statement-breakpoint
UPDATE `projects` SET `db_build` = CASE
  WHEN json_extract(`db_base`, '$.state') = 'building' AND json_extract(`db_base`, '$.replacing.prior.state') = 'failed' AND json_extract(`db_base`, '$.replacing.prior.interrupted') IS NULL THEN json_object(
    'from', CASE WHEN json_extract(`db_base`, '$.replacing.prior.replaceFailed.sessionId') IS NULL THEN 'dump' ELSE 'session' END,
    'sessionId', json_extract(`db_base`, '$.replacing.prior.replaceFailed.sessionId'),
    'state', 'failed',
    'error', json_extract(`db_base`, '$.replacing.prior.error'))
  WHEN json_extract(`db_base`, '$.state') = 'building' THEN json_object(
    'from', CASE WHEN json_extract(`db_base`, '$.replacing.sessionId') IS NULL THEN 'dump' ELSE 'session' END,
    'sessionId', json_extract(`db_base`, '$.replacing.sessionId'),
    'state', 'failed',
    'error', 'Interrupted by a restart of Knecht',
    'interrupted', CASE WHEN json_extract(`db_base`, '$.replacing') IS NULL OR json_extract(`db_base`, '$.replacing.sessionId') IS NOT NULL THEN json('true') END)
  WHEN json_extract(`db_base`, '$.state') = 'failed' OR json_extract(`db_base`, '$.replaceFailed') IS NOT NULL THEN json_object(
    'from', CASE WHEN json_extract(`db_base`, '$.replaceFailed.sessionId') IS NULL THEN 'dump' ELSE 'session' END,
    'sessionId', json_extract(`db_base`, '$.replaceFailed.sessionId'),
    'state', 'failed',
    'error', COALESCE(json_extract(`db_base`, '$.replaceFailed.error'), json_extract(`db_base`, '$.error')),
    'interrupted', CASE WHEN json_extract(`db_base`, '$.interrupted') THEN json('true') END)
END;--> statement-breakpoint
UPDATE `projects` SET `db_build` = json_remove(`db_build`, '$.sessionId') WHERE json_type(`db_build`, '$.sessionId') = 'null';--> statement-breakpoint
UPDATE `projects` SET `db_build` = json_remove(`db_build`, '$.interrupted') WHERE json_type(`db_build`, '$.interrupted') = 'null';--> statement-breakpoint
UPDATE `projects` SET `db_base` = CASE
  WHEN json_extract(`db_base`, '$.state') = 'ready' THEN json_object('volume', json_extract(`db_base`, '$.volume'), 'database', json_extract(`db_base`, '$.database'), 'builtAt', json_extract(`db_base`, '$.builtAt'))
  WHEN json_extract(`db_base`, '$.state') = 'building' AND json_extract(`db_base`, '$.replacing.prior.state') = 'ready' THEN json_object('volume', json_extract(`db_base`, '$.replacing.prior.volume'), 'database', json_extract(`db_base`, '$.replacing.prior.database'), 'builtAt', json_extract(`db_base`, '$.replacing.prior.builtAt'))
END WHERE `db_base` IS NOT NULL;

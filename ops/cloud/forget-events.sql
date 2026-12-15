-- What Keycloak's events still say about people who no longer have an account: their sign-ins (with an IP address) and
-- what the service did for their account. Keycloak keeps them when it deletes a person, and has no command to delete one
-- person's events: it only clears a whole realm, or the events older than 30 days (the realm's settings). The daily job
-- runs this on Keycloak's database before the backup (ops/cloud/backup.sh), so that the backup does not hold them either.
BEGIN;

DELETE FROM event_entity AS e
 WHERE e.user_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM user_entity AS u WHERE u.id = e.user_id);

-- resource_path: users/<the person's id>, then what was done to them.
DELETE FROM admin_event_entity AS a
 WHERE a.resource_path LIKE 'users/%'
   AND NOT EXISTS (SELECT 1 FROM user_entity AS u WHERE u.id = split_part(a.resource_path, '/', 2));

COMMIT;

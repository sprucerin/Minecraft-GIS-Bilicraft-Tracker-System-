import type {Store} from "./store.ts";

type Reader=Pick<Store,"sql">;

// Both layouts are schema version 1. Check the actual connection, including
// the statistics worker and the independent read-only backup connection.
export function hasEntryArrival(s:Reader){
  return !!s.sql("SELECT 1 FROM pragma_table_info('session_entries') WHERE name='arrival'").get();
}

export function sessionRows(s:Reader){
  // Early clipped exports kept the incoming distance but no timestamp.
  // Attribute it to the first retained destination, or to the clipped start
  // if retention has already removed all points from that session.
  const arrival=hasEntryArrival(s)?"e.arrival":`CASE WHEN e.meters IS NOT NULL THEN coalesce((
    SELECT p.timestamp FROM points p WHERE p.name=sessions.playerName
      AND p.timestamp>=sessions.startTime AND p.sessionStart=sessions.startTime
      AND p.timestamp<=coalesce(sessions.endTime,sessions.startTime+round(sessions.durationSeconds*1000))
    ORDER BY p.timestamp,p.id LIMIT 1
  ),sessions.startTime) END`;
  return `SELECT sessions.*,e.meters entryMeters,${arrival} entryAt
    FROM sessions LEFT JOIN session_entries e ON e.sessionId=sessions.id`;
}

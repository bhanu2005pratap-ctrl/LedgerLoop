const GroupActivity = require("../models/GroupActivity");

/**
 * Record a server-authored group event. Call inside the same MongoDB session
 * as the business mutation whenever the mutation already uses a transaction.
 * This service is intentionally group-only: it accepts a required groupId and
 * is never imported by the non-group expense controllers.
 */
async function recordGroupActivity({
    groupId,
    type,
    actorId = null,
    actorName,
    entityType = null,
    entityId = null,
    details = {},
    session = null
}) {
    if (!groupId) throw new Error("A group activity must belong to a group.");
    if (!type) throw new Error("A group activity type is required.");

    const safeActorName = String(actorName || "A group member").trim().slice(0, 100) || "A group member";
    const safeDetails = details && typeof details === "object" && !Array.isArray(details) ? details : {};
    const payload = {
        groupId,
        type,
        actorId,
        actorName: safeActorName,
        entityType,
        entityId,
        details: safeDetails
    };

    const options = session ? { session } : {};
    const [activity] = await GroupActivity.create([payload], options);
    return activity;
}

module.exports = { recordGroupActivity };

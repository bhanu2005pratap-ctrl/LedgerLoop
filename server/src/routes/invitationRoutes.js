const express = require("express");
const requireAuth = require("../middleware/auth");
const {
    previewInvitation,
    acceptInvitation,
    declineInvitation,
    listMyInvitations,
    acceptMyInvitation,
    declineMyInvitation,
    previewGroupJoinLink,
    acceptGroupJoinLink
} = require("../controllers/invitationController");

const router = express.Router();

// In-app inbox: invitations addressed to the authenticated user's account/email.
router.get("/mine", requireAuth, listMyInvitations);
router.post("/mine/:invitationId/accept", requireAuth, acceptMyInvitation);
router.post("/mine/:invitationId/decline", requireAuth, declineMyInvitation);

// Public previews and authenticated actions for targeted email invitations.
router.get("/:token", previewInvitation);
router.post("/:token/accept", requireAuth, acceptInvitation);
router.post("/:token/decline", requireAuth, declineInvitation);

// Public previews and authenticated join actions for owner-generated group links.
router.get("/join-links/:token", previewGroupJoinLink);
router.post("/join-links/:token/accept", requireAuth, acceptGroupJoinLink);

module.exports = router;

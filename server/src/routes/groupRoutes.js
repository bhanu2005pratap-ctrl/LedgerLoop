const express = require("express");
const { listGroupActivity } = require("../controllers/groupActivityController");
const requireAuth = require("../middleware/auth");
const {
    createGroup,
    listGroups,
    getGroup,
    updateGroup,
    removeMember,
    leaveGroup
} = require("../controllers/groupController");
const {
    createExpense,
    listExpenses,
    listExpenseDescriptionSuggestions,
    getGroupBalances,
    getSettlementSuggestions,
    createSettlement,
    listSettlements,
    reverseExpense,
    correctExpense,
    deleteExpense,
    updateExpenseCategory
} = require("../controllers/financialController");

const {
    createInvitation,
    listInvitations,
    resendInvitation,
    revokeInvitation,
    createGroupJoinLink,
    revokeGroupJoinLink
} = require("../controllers/invitationController");

const router = express.Router();
router.use(requireAuth);

router.route("/")
    .post(createGroup)
    .get(listGroups);

router.get("/:groupId", getGroup);
router.patch("/:groupId", updateGroup);
router.get("/:groupId/activity", listGroupActivity);
router.post("/:groupId/leave", leaveGroup);
router.post("/:groupId/members/:userId/remove", removeMember);

router.route("/:groupId/invitations")
    .post(createInvitation)
    .get(listInvitations);
router.post("/:groupId/invitations/:invitationId/resend", resendInvitation);
router.post("/:groupId/invitations/:invitationId/revoke", revokeInvitation);

// Any active member can generate a group-wide share link; the link creator or owner can revoke it.
router.post("/:groupId/join-links", createGroupJoinLink);
router.post("/:groupId/join-links/:joinLinkId/revoke", revokeGroupJoinLink);

router.route("/:groupId/expenses")
    .post(createExpense)
    .get(listExpenses);
router.get("/:groupId/expenses/suggestions", listExpenseDescriptionSuggestions);

router.get("/:groupId/balances", getGroupBalances);
router.get("/:groupId/settlements/suggestions", getSettlementSuggestions);

router.route("/:groupId/settlements")
    .post(createSettlement)
    .get(listSettlements);

router.post(
    "/:groupId/expenses/:expenseId/reverse",
    reverseExpense
);
router.post(
    "/:groupId/expenses/:expenseId/correct",
    correctExpense
);
router.post(
    "/:groupId/expenses/:expenseId/delete",
    deleteExpense
);
router.patch(
    "/:groupId/expenses/:expenseId/category",
    updateExpenseCategory
);

module.exports = router;

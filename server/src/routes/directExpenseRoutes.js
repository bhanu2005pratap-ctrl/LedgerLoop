const express = require("express");
const requireAuth = require("../middleware/auth");
const {
    listDirectPeople,
    createDirectExpense,
    getDirectPersonActivity,
    listDirectExpenses,
    listDirectExpenseDescriptionSuggestions,
    createDirectSettlement,
    reverseDirectExpense,
    deleteDirectExpense,
    correctDirectExpense,
    updateDirectExpenseCategory
} = require("../controllers/directExpenseController");

const router = express.Router();
router.use(requireAuth);

router.get("/people", listDirectPeople);
router.post("/expenses", createDirectExpense);

// A ledger is identified by its complete, sorted participant set (dot-separated IDs).
// Keep the original two-person URLs below for existing clients and bookmarks.
router.get("/ledger/:ledgerSlug", getDirectPersonActivity);
router.get("/ledger/:ledgerSlug/expenses/suggestions", listDirectExpenseDescriptionSuggestions);
router.get("/ledger/:ledgerSlug/expenses", listDirectExpenses);
router.post("/ledger/:ledgerSlug/settlements", createDirectSettlement);
router.post("/ledger/:ledgerSlug/expenses/:expenseId/reverse", reverseDirectExpense);
router.post("/ledger/:ledgerSlug/expenses/:expenseId/delete", deleteDirectExpense);
router.post("/ledger/:ledgerSlug/expenses/:expenseId/correct", correctDirectExpense);
router.patch("/ledger/:ledgerSlug/expenses/:expenseId/category", updateDirectExpenseCategory);

router.get("/:otherUserId", getDirectPersonActivity);
router.get("/:otherUserId/expenses/suggestions", listDirectExpenseDescriptionSuggestions);
router.get("/:otherUserId/expenses", listDirectExpenses);
router.post("/:otherUserId/settlements", createDirectSettlement);
router.post("/:otherUserId/expenses/:expenseId/reverse", reverseDirectExpense);
router.post("/:otherUserId/expenses/:expenseId/delete", deleteDirectExpense);
router.post("/:otherUserId/expenses/:expenseId/correct", correctDirectExpense);
router.patch("/:otherUserId/expenses/:expenseId/category", updateDirectExpenseCategory);

module.exports = router;

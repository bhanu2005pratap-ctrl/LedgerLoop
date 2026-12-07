const express = require("express");
const requireAuth = require("../middleware/auth");
const { getBudgets, saveBudget, deleteBudget } = require("../controllers/budgetController");

const router = express.Router();
router.use(requireAuth);
router.get("/", getBudgets);
router.put("/:category", saveBudget);
router.delete("/:category", deleteBudget);

module.exports = router;

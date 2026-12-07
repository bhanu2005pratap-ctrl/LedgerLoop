const express = require("express");
const requireAuth = require("../middleware/auth");
const requireAdmin = require("../middleware/requireAdmin");
const { getOverview, listUsers } = require("../controllers/adminController");

const router = express.Router();
router.use(requireAuth, requireAdmin);
router.get("/overview", getOverview);
router.get("/users", listUsers);

module.exports = router;

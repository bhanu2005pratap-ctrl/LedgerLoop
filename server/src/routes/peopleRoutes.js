const express = require("express");
const requireAuth = require("../middleware/auth");
const { searchPeople } = require("../controllers/peopleController");

const router = express.Router();
router.use(requireAuth);
router.get("/search", searchPeople);

module.exports = router;

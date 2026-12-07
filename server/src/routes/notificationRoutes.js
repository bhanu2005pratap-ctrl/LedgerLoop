const express = require("express");
const requireAuth = require("../middleware/auth");
const {
    listMyNotifications,
    markNotificationRead,
    markAllNotificationsRead
} = require("../controllers/notificationController");

const router = express.Router();
router.use(requireAuth);
router.get("/", listMyNotifications);
router.patch("/read-all", markAllNotificationsRead);
router.patch("/:notificationId/read", markNotificationRead);

module.exports = router;

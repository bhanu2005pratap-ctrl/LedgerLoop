require("dotenv").config();
const { verifySmtpConnection } = require("../src/services/emailService");

verifySmtpConnection()
    .then(() => {
        console.log("SMTP connection and authentication succeeded.");
        process.exit(0);
    })
    .catch((error) => {
        console.error("SMTP check failed:", error.message);
        process.exit(1);
    });

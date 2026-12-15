"use strict";

const router = require("express").Router();

router.use("/auth", require("./auth"));
router.use("/users", require("./users"));
router.use("/coverage-areas", require("./coverageAreas"));
router.use("/streets", require("./streets"));
router.use("/reports", require("./reports"));
router.use("/advisories", require("./advisories"));
router.use("/assistance-requests", require("./assistanceRequests"));

module.exports = router;

"use strict";

const app = require("./app");

const port = process.env.PORT || 3000;

app.listen(port, () => {
  console.log(`FloodFlow CDO API listening at http://localhost:${port}`);
  console.log(`Swagger UI / API docs:        http://localhost:${port}/api`);
});

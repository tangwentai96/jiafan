import React from "react";
import { createRoot } from "react-dom/client";
import DinnerApp from "../app/DinnerApp";
import "../app/globals.css";

const root = document.getElementById("root");

if (!root) {
  throw new Error("Missing application root");
}

createRoot(root).render(
  <React.StrictMode>
    <DinnerApp />
  </React.StrictMode>,
);


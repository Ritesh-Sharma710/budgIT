import type { TableName } from "@/data/db";

/** Human labels for the tables that appear in backups and import previews. */
export const TABLE_LABELS: Record<TableName, string> = {
  transactions: "Transactions",
  categories: "Categories",
  paymentMethods: "Payment methods",
  budgets: "Monthly budgets",
  categoryBudgets: "Category budgets",
  goals: "Savings goals",
  goalContributions: "Goal contributions",
  recurring: "Recurring rules",
  settings: "Settings",
};

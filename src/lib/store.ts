import { isDbReady } from "./store/db-lifecycle";
import { usersRepo } from "./store/users-repo";
import { accountsCategoriesRepo } from "./store/accounts-categories-repo";
import { ledgerRepo } from "./store/ledger-repo";
import { rulesRepo } from "./store/rules-repo";
import { budgetsPlanningRepo } from "./store/budgets-planning-repo";
import { taxRepo } from "./store/tax-repo";
import { householdRepo } from "./store/household-repo";
import { backupsSyncRepo } from "./store/backups-sync-repo";

export * from "./store/types";
export { getBudgetPeriodDateWindow } from "./store/budgets-planning-repo";

export const store = {
  isDbReady,
  ...usersRepo,
  ...accountsCategoriesRepo,
  ...ledgerRepo,
  ...rulesRepo,
  ...budgetsPlanningRepo,
  ...taxRepo,
  ...householdRepo,
  ...backupsSyncRepo,
};

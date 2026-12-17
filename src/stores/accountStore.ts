import { create } from "zustand";
import { setSetting } from "../services/db/settings";

export interface Account {
  id: string;
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
  isActive: boolean;
  provider?: string;
}

export interface AccountSyncState {
  status: "syncing" | "done" | "error";
  text: string;
  detail?: string;
  syncedCount?: number;
  totalCount?: number;
}

export function sortAccountsByOrder(accounts: Account[], savedOrderJson?: string | null): Account[] {
  if (!savedOrderJson) return accounts;
  try {
    const order = JSON.parse(savedOrderJson) as unknown;
    if (!Array.isArray(order)) return accounts;
    const rank = new Map<string, number>();
    order.forEach((id, idx) => {
      if (typeof id === "string" && !rank.has(id)) rank.set(id, idx);
    });
    return [...accounts].sort((a, b) => {
      const ra = rank.get(a.id);
      const rb = rank.get(b.id);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return 0;
    });
  } catch {
    return accounts;
  }
}

interface AccountState {
  accounts: Account[];
  activeAccountId: string | null;
  syncStatusByAccount: Record<string, AccountSyncState>;
  setAccounts: (accounts: Account[], restoredId?: string | null) => void;
  setActiveAccount: (id: string) => void;
  reorderAccounts: (orderedIds: string[]) => void;
  addAccount: (account: Account) => void;
  removeAccount: (id: string) => void;
  setAccountSyncStatus: (accountId: string, state: AccountSyncState | null) => void;
}

export const useAccountStore = create<AccountState>((set) => ({
  accounts: [],
  activeAccountId: null,
  syncStatusByAccount: {},

  setAccounts: (accounts, restoredId) => {
    const activeId = (restoredId && accounts.some((a) => a.id === restoredId))
      ? restoredId
      : accounts[0]?.id ?? null;
    set({ accounts, activeAccountId: activeId });
  },

  setActiveAccount: (activeAccountId) => {
    setSetting("active_account_id", activeAccountId).catch(() => {});
    set({ activeAccountId });
  },

  reorderAccounts: (orderedIds) => {
    set((state) => {
      const byId = new Map(state.accounts.map((a) => [a.id, a]));
      const reordered: Account[] = [];
      for (const id of orderedIds) {
        const acct = byId.get(id);
        if (acct) {
          reordered.push(acct);
          byId.delete(id);
        }
      }
      for (const remaining of byId.values()) {
        reordered.push(remaining);
      }
      setSetting("account_tab_order", JSON.stringify(reordered.map((a) => a.id))).catch(() => {});
      return { accounts: reordered };
    });
  },

  addAccount: (account) =>
    set((state) => ({
      accounts: [...state.accounts, account],
      activeAccountId: state.activeAccountId ?? account.id,
    })),

  removeAccount: (id) =>
    set((state) => {
      const accounts = state.accounts.filter((a) => a.id !== id);
      const { [id]: _removed, ...restSyncStatus } = state.syncStatusByAccount;
      return {
        accounts,
        syncStatusByAccount: restSyncStatus,
        activeAccountId:
          state.activeAccountId === id
            ? (accounts[0]?.id ?? null)
            : state.activeAccountId,
      };
    }),

  setAccountSyncStatus: (accountId, syncState) =>
    set((state) => {
      if (!syncState) {
        if (!(accountId in state.syncStatusByAccount)) return state;
        const { [accountId]: _removed, ...rest } = state.syncStatusByAccount;
        return { syncStatusByAccount: rest };
      }
      return {
        syncStatusByAccount: {
          ...state.syncStatusByAccount,
          [accountId]: syncState,
        },
      };
    }),
}));

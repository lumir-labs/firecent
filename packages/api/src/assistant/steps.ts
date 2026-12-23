import type { AssistantStepIcon } from "./types";

type StepCopy = { running: string; done: string; icon: AssistantStepIcon };

const COPY: Record<string, { es: [string, string]; en: [string, string]; icon: AssistantStepIcon }> = {
  get_accounts: {
    es: ["Leyendo tus cuentas", "Leyó tus cuentas"],
    en: ["Reading your accounts", "Read your accounts"],
    icon: "accounts",
  },
  list_categories: {
    es: ["Leyendo tus categorías", "Leyó tus categorías"],
    en: ["Reading your categories", "Read your categories"],
    icon: "categories",
  },
  search_records: {
    es: ["Buscando en tus movimientos", "Buscó en tus movimientos"],
    en: ["Searching your transactions", "Searched your transactions"],
    icon: "search",
  },
  get_month_overview: {
    es: ["Revisando tu mes", "Revisó tu mes"],
    en: ["Reviewing your month", "Reviewed your month"],
    icon: "month",
  },
  get_debts: {
    es: ["Leyendo tus deudas", "Leyó tus deudas"],
    en: ["Reading your debts", "Read your debts"],
    icon: "debts",
  },
  get_recurring: {
    es: ["Leyendo tus pagos recurrentes", "Leyó tus pagos recurrentes"],
    en: ["Reading your recurring payments", "Read your recurring payments"],
    icon: "recurring",
  },
  list_unmatched_transfers: {
    es: ["Buscando transferencias sin pareja", "Buscó transferencias sin pareja"],
    en: ["Looking for unmatched transfers", "Looked for unmatched transfers"],
    icon: "transfer",
  },
  check_account_balance: {
    es: ["Comparando la cuenta con el banco", "Comparó la cuenta con el banco"],
    en: ["Comparing the account with the bank", "Compared the account with the bank"],
    icon: "document",
  },
  create_record: {
    es: ["Creando el movimiento", "Creó el movimiento"],
    en: ["Creating the transaction", "Created the transaction"],
    icon: "create",
  },
  update_created_record: {
    es: ["Corrigiendo el movimiento", "Corrigió el movimiento"],
    en: ["Fixing the transaction", "Fixed the transaction"],
    icon: "edit",
  },
  stage_statement_extraction: {
    es: ["Extrayendo y conciliando el estado de cuenta", "Concilió el estado de cuenta"],
    en: ["Extracting and reconciling the statement", "Reconciled the statement"],
    icon: "document",
  },
};

/** What the user reads for each tool. Internal names never leave the server. */
export function stepCopy(tool: string, locale: "es" | "en"): StepCopy {
  const copy = COPY[tool];
  if (!copy) {
    return locale === "es"
      ? { running: "Consultando tus datos", done: "Consultó tus datos", icon: "search" }
      : { running: "Checking your data", done: "Checked your data", icon: "search" };
  }
  const [running, done] = copy[locale];
  return { running, done, icon: copy.icon };
}

/** Models sometimes name a tool in their answer; the user should not see it. */
export function scrubToolNames(text: string): string {
  const names = Object.keys(COPY).join("|");
  return text.replace(new RegExp("`?\\b(?:" + names + ")\\b(?:\\(\\))?`?", "g"), "Firecent");
}

const ES_WORDS = /[ñ¿¡]|(?<!\p{L})(?:el|la|los|las|esta|este|esto|es|en|mi|mis|con|por|para|qué|que|cuánto|gasté|pagué|saldo|cuenta|tarjeta|ayer|hoy|busca|registra|importa)(?!\p{L})/giu;
const EN_WORDS = /\b(?:the|this|that|is|my|with|for|what|how|much|did|spent|paid|balance|account|card|yesterday|today|find|record|import|on|of)\b/gi;

/** Language of a message when it is clear; otherwise the one of the app. */
export function messageLocale(text: string, appLocale: "es" | "en"): "es" | "en" {
  const es = text.match(ES_WORDS)?.length ?? 0;
  const en = text.match(EN_WORDS)?.length ?? 0;
  if (Math.abs(es - en) < 2) return appLocale;
  return es > en ? "es" : "en";
}

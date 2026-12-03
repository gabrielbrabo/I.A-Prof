// Codigo fixo deste aparelho/navegador (nao identifica a pessoa): ajuda o servidor a perceber
// quando o mesmo aparelho cria outra conta para reiniciar o teste gratis.
const CHAVE = "iaprof.dispositivo";
export function idDispositivo(): string {
  try {
    let id = localStorage.getItem(CHAVE);
    if (!id) {
      id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(CHAVE, id);
    }
    return id;
  } catch {
    return "";
  }
}

// CPF: so numeros, com mascara 000.000.000-00
export const mascaraCpf = (v: string) =>
  v
    .replace(/\D/g, "")
    .slice(0, 11)
    .replace(/(\d{3})(\d)/, "$1.$2")
    .replace(/(\d{3})(\d)/, "$1.$2")
    .replace(/(\d{3})(\d{1,2})$/, "$1-$2");
export function cpfValido(cpf: string): boolean {
  const c = cpf.replace(/\D/g, "");
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  const dig = (n: number) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += Number(c[i]) * (n + 1 - i);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dig(9) === Number(c[9]) && dig(10) === Number(c[10]);
}

// Aviso para mostrar depois de entrar (ex.: "juntamos sua outra conta")
export const guardarAvisoConta = (t: string | null | undefined) => {
  try {
    if (t) sessionStorage.setItem("iaprof.avisoConta", t);
  } catch {
    /* ignora */
  }
};
export const lerAvisoConta = () => {
  try {
    const t = sessionStorage.getItem("iaprof.avisoConta");
    sessionStorage.removeItem("iaprof.avisoConta");
    return t;
  } catch {
    return null;
  }
};

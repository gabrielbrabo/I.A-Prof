import { useState } from "react";
import { contaApi } from "../api/conta";
import { cpfValido, mascaraCpf } from "../lib/dispositivo";
import { sair } from "../lib/sessao";

// Conta nova sem CPF (ex.: entrou com Google): pede o CPF antes de usar. Um teste gratis por professor.
// Nao fecha clicando fora; da para sair da conta.
export function ModalCpf({ onPronto }: { onPronto: (aviso: string | null) => void }) {
  const [cpf, setCpf] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    if (!cpfValido(cpf)) return setErro("CPF inválido. Confira os números.");
    setErro(null);
    setEnviando(true);
    try {
      const r = await contaApi.informarCpf(cpf);
      onPronto(r.aviso ?? null);
    } catch (e2) {
      setErro(e2 instanceof Error ? e2.message : "Não foi possível salvar");
    } finally {
      setEnviando(false);
    }
  }
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true">
      <form onSubmit={enviar} className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl">
        <p className="text-lg font-bold text-slate-900">Falta só o seu CPF</p>
        <p className="mt-1 text-sm text-slate-600">O teste grátis é um por professor. Informe seu CPF para liberar. Guardamos só um código dele, nunca o número.</p>
        <input
          className="mt-3 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-base focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
          value={cpf}
          onChange={(e) => setCpf(mascaraCpf(e.target.value))}
          inputMode="numeric"
          placeholder="000.000.000-00"
          autoFocus
        />
        {erro && <p className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{erro}</p>}
        <button disabled={enviando} className="mt-4 w-full rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
          {enviando ? "Salvando..." : "Continuar"}
        </button>
        <button type="button" onClick={sair} className="mt-2 w-full py-1.5 text-xs text-slate-500 hover:text-slate-700">
          Sair da conta
        </button>
      </form>
    </div>
  );
}

// Aviso depois que o sistema juntou contas do mesmo professor
export function AvisoContaUnida({ texto, onFechar }: { texto: string; onFechar: () => void }) {
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl">
        <p className="text-lg font-bold text-slate-900">🔗 Suas contas foram unidas</p>
        <p className="mt-2 text-sm leading-relaxed text-slate-700">{texto}</p>
        <div className="mt-4 flex justify-end">
          <button onClick={onFechar} className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
            Entendi
          </button>
        </div>
      </div>
    </div>
  );
}

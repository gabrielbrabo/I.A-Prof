import { createHash } from "crypto";
import mongoose from "mongoose";
import { Usuario } from "../models/Usuario";
import { Assinatura } from "../models/Assinatura";
import { Atividade } from "../models/Atividade";
import { CompraCredito } from "../models/CompraCredito";
import { Correcao } from "../models/Correcao";
import { EnvioPlano } from "../models/EnvioPlano";
import { PerfilAtividade } from "../models/PerfilAtividade";
import { PlanoCurso } from "../models/PlanoCurso";
import { RegistroAula } from "../models/RegistroAula";
import { Turma } from "../models/Turma";
import { UsoMensal } from "../models/UsoMensal";
import { limparCacheConta } from "../middleware/auth";

// ---------- Uma conta por professor (teste gratis nao reinicia trocando de e-mail) ----------

// CPF guardado so como hash (o mesmo usado no D.E.V), nunca o numero
const SAL_CPF = process.env.DIARIO_CPF_SAL || "iaprof-dev-cpf-v1"; // mesmo do D.E.V (diarioController)
export const hashCpf = (cpf: string) => createHash("sha256").update(`${SAL_CPF}:${cpf.replace(/\D/g, "")}`).digest("hex");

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

export const mascararEmail = (e: string) => {
  const [u, d] = e.split("@");
  return `${u.slice(0, 2)}${"*".repeat(Math.max(1, u.length - 2))}@${d ?? ""}`;
};

type Motivo = "cpf" | "dev" | "aparelho" | "manual";
const TEXTO_MOTIVO: Record<Motivo, string> = { cpf: "mesmo CPF", dev: "mesmo D.E.V (CPF)", aparelho: "mesmo aparelho", manual: "ligada pelo suporte" };

// Outra conta (principal) do mesmo professor pelo CPF (do cadastro ou do D.E.V)
export async function contaComCpf(h: string, exceto: unknown) {
  const u = await Usuario.findOne({ $or: [{ cpfHash: h }, { diarioCpf: h }], _id: { $ne: exceto } });
  if (!u) return null;
  return u.contaPrincipal ? await Usuario.findById(u.contaPrincipal) : u;
}

// Junta a conta ANTIGA na NOVA: dados vao para a nova, o teste continua de onde parou
// (soma o usado e fica com o prazo mais cedo) e a antiga fica LIGADA (entrar com ela abre a nova).
export async function ligarContas(antigaId: unknown, novaId: unknown, motivo: Motivo, apagarAntiga = false) {
  const antiga = await Usuario.findById(antigaId);
  const nova = await Usuario.findById(novaId);
  if (!antiga || !nova || String(antiga._id) === String(nova._id)) return null;
  const A = antiga._id;
  const N = nova._id;
  const criadaAntiga = (antiga as unknown as { createdAt: Date }).createdAt;
  const criadaNova = (nova as unknown as { createdAt: Date }).createdAt;
  const testeAulas = (antiga.testeAulas ?? 0) + (nova.testeAulas ?? 0);
  const testeAtividades = (antiga.testeAtividades ?? 0) + (nova.testeAtividades ?? 0);
  const testeAte = new Date(Math.min(new Date(antiga.testeAte).getTime(), new Date(nova.testeAte).getTime()));
  const criadoEm = new Date(Math.min(new Date(criadaAntiga).getTime(), new Date(criadaNova).getTime()));

  // 1) dados do professor
  for (const m of [RegistroAula, Atividade, Correcao, PlanoCurso, Turma, CompraCredito, EnvioPlano] as mongoose.Model<any>[]) {
    await m.updateMany({ usuario: A }, { $set: { usuario: N } });
  }
  // 2) consumo de I.A: soma ciclos iguais (ex.: "teste"), move os outros
  for (const u of await UsoMensal.find({ usuario: A }).lean()) {
    const campos = { custoCentavos: u.custoCentavos ?? 0, chamadas: u.chamadas ?? 0, aulas: u.aulas ?? 0, atividades: u.atividades ?? 0, correcoes: u.correcoes ?? 0 };
    await UsoMensal.updateOne({ usuario: N, mes: u.mes }, { $inc: campos }, { upsert: true });
  }
  await UsoMensal.deleteMany({ usuario: A });
  // 3) o que a I.A aprendeu: fica o da antiga se a nova ainda nao tem
  if (!(await PerfilAtividade.exists({ usuario: N }))) await PerfilAtividade.updateOne({ usuario: A }, { $set: { usuario: N } });
  else await PerfilAtividade.deleteOne({ usuario: A });
  // 4) assinatura: so move se a nova nao tem
  const [assA, assN] = await Promise.all([Assinatura.findOne({ usuario: A }).lean(), Assinatura.findOne({ usuario: N }).lean()]);
  if (assA && !assN) await Assinatura.updateOne({ usuario: A }, { $set: { usuario: N } });
  // 5) D.E.V e CPF: passam para a nova se ela ainda nao tem
  const extra: Record<string, unknown> = {};
  if (!nova.diarioCpf && antiga.diarioCpf) {
    Object.assign(extra, { diarioCpf: antiga.diarioCpf, diario: antiga.diario, diarioSaiu: false });
    await Usuario.updateOne({ _id: A }, { $unset: { diarioCpf: 1 } });
  }
  if (!nova.cpfHash && antiga.cpfHash) extra.cpfHash = antiga.cpfHash;
  // 6) teste continua de onde parou + creditos somados + aparelhos
  await Usuario.collection.updateOne(
    { _id: N },
    {
      $set: { testeAulas, testeAtividades, testeAte, testeHerdado: true, createdAt: criadoEm, ...extra },
      $inc: { creditosCentavos: antiga.creditosCentavos ?? 0 },
      $addToSet: { dispositivos: { $each: antiga.dispositivos ?? [] } },
      $push: { suspeitas: { email: antiga.email, motivo: TEXTO_MOTIVO[motivo], ligada: true, em: new Date() } },
    } as never
  );
  // 7) conta antiga fica ligada (ou e apagada)
  await Usuario.updateMany({ contaPrincipal: A }, { $set: { contaPrincipal: N } });
  if (apagarAntiga) await Usuario.deleteOne({ _id: A });
  else await Usuario.updateOne({ _id: A }, { $set: { contaPrincipal: N, creditosCentavos: 0, diario: { token: null, nome: null, escolas: [], conectadoEm: null } } });
  limparCacheConta(String(A));
  return { antiga: antiga.email, nova: nova.email, ambasAssinatura: !!(assA && assN) };
}

// Conta nova num aparelho que ja teve outra conta: NAO ganha teste novo (continua o teste das outras)
// e fica marcada para o suporte conferir. Nao junta os dados: pode ser um computador da escola usado por 2 professores.
export async function conferirAparelho(novaId: unknown, dispositivo: string | null | undefined) {
  if (!dispositivo) return;
  const outras = await Usuario.find({ dispositivos: dispositivo, _id: { $ne: novaId }, contaPrincipal: null }).select("email testeAte testeAulas testeAtividades createdAt").lean();
  if (!outras.length) return;
  const nova = await Usuario.findById(novaId).select("testeAte testeAulas testeAtividades").lean();
  if (!nova) return;
  const prazo = Math.min(new Date(nova.testeAte).getTime(), ...outras.map((o) => new Date(o.testeAte).getTime()));
  await Usuario.updateOne(
    { _id: novaId },
    {
      $set: {
        testeAte: new Date(prazo),
        testeAulas: Math.max(nova.testeAulas ?? 0, ...outras.map((o) => o.testeAulas ?? 0)),
        testeAtividades: Math.max(nova.testeAtividades ?? 0, ...outras.map((o) => o.testeAtividades ?? 0)),
        testeHerdado: true,
      },
      $push: { suspeitas: { $each: outras.map((o) => ({ email: o.email, motivo: TEXTO_MOTIVO.aparelho, ligada: false, em: new Date() })) } },
    }
  );
}

// Guarda o aparelho usado para entrar (ate 20 por conta)
export async function lembrarAparelho(usuarioId: unknown, dispositivo: string | null | undefined) {
  if (!dispositivo) return;
  await Usuario.updateOne({ _id: usuarioId }, { $push: { dispositivos: { $each: [dispositivo], $slice: -20 } } });
  await Usuario.updateOne({ _id: usuarioId }, [{ $set: { dispositivos: { $setUnion: ["$dispositivos", []] } } }] as never);
}

import mongoose from "mongoose";
import { connectDb } from "../config/db";
import { ligarContas } from "../services/contas";
import { Usuario } from "../models/Usuario";
import { Assinatura } from "../models/Assinatura";
import { Atividade } from "../models/Atividade";
import { Correcao } from "../models/Correcao";
import { PlanoCurso } from "../models/PlanoCurso";
import { RegistroAula } from "../models/RegistroAula";
import { Turma } from "../models/Turma";

// Junta duas contas do MESMO professor (ex.: criou outra conta com outro e-mail).
// Tudo da conta ANTIGA passa para a NOVA: aulas, atividades, correcoes, planos, turmas, consumo de I.A,
// creditos e o teste gratis continua de onde parou (aulas/atividades usadas e os dias que faltam — NAO reinicia).
// As DUAS contas continuam funcionando como UMA: entrar com o e-mail antigo (e a senha dele) abre a conta nova.
// (use --apagarAntiga para apagar a conta antiga em vez de ligar)
//
// Uso:
//   npm run mesclar:contas -- --de antigo@email.com --para novo@email.com --conferir   (so mostra, nao muda nada)
//   npm run mesclar:contas -- --de antigo@email.com --para novo@email.com
function arg(nome: string): string | undefined {
  const i = process.argv.indexOf(`--${nome}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const fmt = (d?: Date | null) => (d ? new Date(d).toLocaleDateString("pt-BR") : "—");

async function main() {
  const de = arg("de")?.trim().toLowerCase();
  const para = arg("para")?.trim().toLowerCase();
  const conferir = process.argv.includes("--conferir");
  const apagarAntiga = process.argv.includes("--apagarAntiga");
  if (!de || !para || de === para) {
    console.error("Uso: npm run mesclar:contas -- --de <email da conta antiga> --para <email da conta nova> [--conferir] [--apagarAntiga]");
    process.exit(1);
  }
  await connectDb();
  // mostra em QUAL banco esta procurando (sem senha) — o erro mais comum e rodar no banco local/de teste
  const c = mongoose.connection;
  console.log(`Banco: ${c.host} / ${c.name} — ${await Usuario.estimatedDocumentCount()} conta(s)`);
  const achar = async (email: string, qual: string) => {
    // aceita maiusculas/espacos invisiveis vindos de copiar e colar
    const limpo = email.replace(/[\s\u200B-\u200D\uFEFF"'<>]/g, "");
    const esc = limpo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const u = (await Usuario.findOne({ email: limpo })) ?? (await Usuario.findOne({ email: { $regex: `^\\s*${esc}\\s*$`, $options: "i" } }));
    if (u) return u;
    const parecidas = await Usuario.find({ email: { $regex: esc.split("@")[0].slice(0, 6), $options: "i" } }).select("email").limit(5).lean();
    throw new Error(
      `Conta ${qual} não encontrada neste banco: ${limpo}` +
        (parecidas.length ? `\nParecidas: ${parecidas.map((x) => x.email).join(", ")}` : "") +
        `\nConfira se a MONGODB_URI aponta para o MESMO banco que você vê no MongoDB (nome do banco: "${c.name}").`
    );
  };
  const antiga = await achar(de, "antiga");
  const nova = await achar(para, "nova");
  const A = antiga._id;
  const N = nova._id;
  if (nova.contaPrincipal) throw new Error(`A conta ${para} já está ligada a outra conta. Use como --para a conta principal.`);

  const criadaAntiga = (antiga as unknown as { createdAt: Date }).createdAt;
  const criadaNova = (nova as unknown as { createdAt: Date }).createdAt;
  // teste gratis: soma o que as duas usaram e fica com o prazo MAIS CEDO (o da conta antiga) — nao ganha dias novos
  const testeAulas = (antiga.testeAulas ?? 0) + (nova.testeAulas ?? 0);
  const testeAtividades = (antiga.testeAtividades ?? 0) + (nova.testeAtividades ?? 0);
  const testeAte = new Date(Math.min(new Date(antiga.testeAte).getTime(), new Date(nova.testeAte).getTime()));
  const criadoEm = new Date(Math.min(new Date(criadaAntiga).getTime(), new Date(criadaNova).getTime()));

  const contar = async () => ({
    aulas: await RegistroAula.countDocuments({ usuario: A }),
    atividades: await Atividade.countDocuments({ usuario: A }),
    correcoes: await Correcao.countDocuments({ usuario: A }),
    planos: await PlanoCurso.countDocuments({ usuario: A }),
    turmas: await Turma.countDocuments({ usuario: A }),
  });
  const [assA, assN] = await Promise.all([Assinatura.findOne({ usuario: A }).lean(), Assinatura.findOne({ usuario: N }).lean()]);

  console.log(`Antiga: ${antiga.nome} <${de}> — criada em ${fmt(criadaAntiga)}, teste: ${antiga.testeAulas ?? 0} aulas, ${antiga.testeAtividades ?? 0} atividades, até ${fmt(antiga.testeAte)}`);
  console.log(`Nova:   ${nova.nome} <${para}> — criada em ${fmt(criadaNova)}, teste: ${nova.testeAulas ?? 0} aulas, ${nova.testeAtividades ?? 0} atividades, até ${fmt(nova.testeAte)}`);
  console.log("Vai para a nova:", await contar());
  console.log(`Teste grátis da nova fica: ${testeAulas} aulas e ${testeAtividades} atividades usadas, até ${fmt(testeAte)} (conta "criada" em ${fmt(criadoEm)})`);
  if (assA && assN) console.log("! As DUAS contas têm assinatura: a da conta nova é mantida; a da antiga NÃO é movida (cancele no Asaas se for o caso).");
  else if (assA) console.log(`Assinatura da antiga (${assA.planoId}, ${assA.status}) passa para a nova.`);
  if (antiga.diarioCpf && nova.diarioCpf && antiga.diarioCpf !== nova.diarioCpf) console.log("! As contas estão ligadas a D.E.V diferentes: fica o D.E.V da conta nova.");
  if (conferir) {
    console.log("\nConferência pronta (nada foi alterado). Rode de novo sem --conferir para mesclar.");
    await mongoose.disconnect();
    return;
  }

  // mesma rotina usada quando o sistema detecta sozinho (mesmo CPF / mesmo D.E.V)
  await ligarContas(A, N, "manual", apagarAntiga);

  console.log(
    `\nPronto: tudo da conta ${de} está na conta ${para}.` +
      (apagarAntiga ? " A conta antiga foi apagada." : ` As duas continuam valendo: entrar com ${de} ou ${para} abre a mesma conta.`)
  );
  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error(e instanceof Error ? e.message : e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});

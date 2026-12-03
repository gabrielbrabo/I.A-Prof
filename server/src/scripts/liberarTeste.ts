import mongoose from "mongoose";
import { connectDb } from "../config/db";
import { TESTE } from "../config/planos";
import { Usuario } from "../models/Usuario";
import { UsoMensal } from "../models/UsoMensal";

// Libera um teste gratis novo (30 dias) para uma conta que o sistema marcou por engano
// (ex.: dois professores diferentes no mesmo computador da escola).
//   npm run liberar:teste -- --email professor@gmail.com
async function main() {
  const i = process.argv.indexOf("--email");
  const email = i >= 0 ? process.argv[i + 1]?.trim().toLowerCase() : "";
  if (!email) {
    console.error("Uso: npm run liberar:teste -- --email <email>");
    process.exit(1);
  }
  await connectDb();
  const u = await Usuario.findOne({ email });
  if (!u) throw new Error(`Conta não encontrada: ${email} (banco: ${mongoose.connection.name})`);
  await Usuario.updateOne(
    { _id: u._id },
    { $set: { testeHerdado: false, testeAte: new Date(Date.now() + TESTE.dias * 86400000), testeAulas: 0, testeAtividades: 0, suspeitas: [] } }
  );
  await UsoMensal.deleteOne({ usuario: u._id, mes: "teste" }); // zera o consumo de I.A do teste
  console.log(`Teste grátis liberado para ${email}: ${TESTE.dias} dias, ${TESTE.aulas} aulas e ${TESTE.atividades} atividades.`);
  await mongoose.disconnect();
}
main().catch(async (e) => {
  console.error(e instanceof Error ? e.message : e);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});

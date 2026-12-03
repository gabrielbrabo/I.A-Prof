import { createHash } from "crypto";
import { Request, Response } from "express";
import { z } from "zod";
import { Usuario } from "../models/Usuario";
import { Atividade } from "../models/Atividade";
import { RegistroAula } from "../models/RegistroAula";
import { diario, ErroDiario } from "../services/diario";
import { diarioLigado } from "../config/env";

// Integracao com o Diario escolar: conectar a conta, listar turmas e enviar a aula salva.

// CPF do D.E.V guardado so como hash (identifica o professor sem guardar o CPF)
import { hashCpf, contaComCpf, ligarContas, mascararEmail as mascarar } from "../services/contas";
export { hashCpf };
const SEM_CONEXAO = { token: null, nome: null, escolas: [], conectadoEm: null };

export async function tokenDo(usuarioId: string) {
  const u = await Usuario.findById(usuarioId).select("diario diarioCpf").lean();
  if (u?.diario?.token && !u.diarioCpf) {
    // conexao antiga (antes da trava de 1 D.E.V por conta): pede para conectar de novo uma vez
    await Usuario.updateOne({ _id: usuarioId }, { $set: { diario: SEM_CONEXAO } });
    return null;
  }
  return u?.diario?.token ?? null;
}

// Token do Diario recusado: desconecta para o professor conectar de novo
export async function tratarErro(res: Response, usuarioId: string, e: unknown) {
  if (e instanceof ErroDiario) {
    if (e.dados.vinculoInvalido) {
      await Usuario.updateOne({ _id: usuarioId }, { $set: { diario: { token: null, nome: null, escolas: [], conectadoEm: null } } });
      return res.status(409).json({ message: e.message, reconectar: true });
    }
    return res.status(e.status >= 500 ? 502 : e.status).json({ message: e.message, ...e.dados });
  }
  throw e;
}

// GET /api/diario -> situacao da conexao
// pedido de conexao em aberto (para a tela mostrar o contador e as instrucoes)
const pedidoAberto = (u: { diarioPedido?: { id?: string | null; expiraEm?: Date | null; emailDev?: string | null } | null } | null) =>
  u?.diarioPedido?.id && u.diarioPedido.expiraEm && u.diarioPedido.expiraEm.getTime() > Date.now()
    ? { id: u.diarioPedido.id, expiraEm: u.diarioPedido.expiraEm.toISOString(), agora: new Date().toISOString(), emailDev: u.diarioPedido.emailDev ?? "" }
    : null;
const SEM_PEDIDO = { id: null, expiraEm: null, cpfHash: null, emailDev: null };

export async function status(req: Request, res: Response) {
  const u = await Usuario.findById(req.usuarioId).select("diario diarioCpf diarioPedido diarioSaiu").lean();
  const conectado = !!u?.diario?.token && !!u.diarioCpf;
  if (u?.diario?.token && !u.diarioCpf) await Usuario.updateOne({ _id: req.usuarioId }, { $set: { diario: SEM_CONEXAO } });
  // Conexao CAIU: ja usou o D.E.V (conectou ou lancou aula/atividade) e hoje esta desconectado sem ter saido por conta propria.
  // O app avisa para o professor nao lancar achando que vai para o diario.
  let caiu = false;
  if (!conectado && !u?.diarioSaiu && !pedidoAberto(u)) {
    caiu =
      !!u?.diarioCpf ||
      !!u?.diario?.token ||
      !!(await RegistroAula.exists({ usuario: req.usuarioId, diarioEnviadoEm: { $ne: null } })) ||
      !!(await Atividade.exists({ usuario: req.usuarioId, "diario.enviadoEm": { $ne: null } }));
  }
  res.json({
    caiu,
    disponivel: diarioLigado(),
    conectado,
    nome: u?.diario?.nome ?? null,
    escolas: u?.diario?.escolas ?? [],
    pedido: conectado ? null : pedidoAberto(u),
  });
}

// POST /api/diario/conectar { cpf, senha } -> a senha vai direto ao Diario e nao e guardada aqui
const conectarSchema = z.object({ cpf: z.string().min(11).max(20), senha: z.string().min(1).max(200) });
export async function conectar(req: Request, res: Response) {
  const p = conectarSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ message: "Informe o CPF e a senha do D.E.V." });
  // 1 D.E.V por conta: esta conta so conecta o D.E.V do proprio professor; cada D.E.V so em uma conta do I.A Prof
  const h = hashCpf(p.data.cpf);
  const eu = await Usuario.findById(req.usuarioId).select("diarioCpf email nome").lean();
  if (eu?.diarioCpf && eu.diarioCpf !== h) {
    return res.status(409).json({ message: "Sua conta do I.A Prof já está ligada ao D.E.V de outro professor. Cada conta só conecta o D.E.V do próprio professor. Se precisar trocar, fale com o suporte." });
  }
  try {
    const r = await diario.vincular(p.data.cpf, p.data.senha, { email: eu?.email ?? "", nome: eu?.nome ?? "" });
    if (r.pendente) {
      // e-mail do I.A Prof diferente do D.E.V: o professor aprova dentro do D.E.V (5 minutos)
      const expiraEm = new Date(Date.now() + Math.max(0, new Date(r.pedido.expiraEm).getTime() - new Date(r.pedido.agora).getTime()));
      await Usuario.updateOne({ _id: req.usuarioId }, { $set: { diarioPedido: { id: r.pedido.id, expiraEm, cpfHash: h, emailDev: r.emailDev || null } } });
      return res.json({ conectado: false, pendente: true, pedido: { id: r.pedido.id, expiraEm: expiraEm.toISOString(), agora: new Date().toISOString(), emailDev: r.emailDev || "" }, nomeDev: r.nome });
    }
    // mesmo D.E.V (CPF + senha conferidos) em outra conta do I.A Prof: e o mesmo professor -> junta as contas
    const unida = await unirMesmoDev(req.usuarioId!, h);
    await Usuario.updateOne({ _id: req.usuarioId }, { $set: { diarioCpf: h, diarioSaiu: false, diarioPedido: SEM_PEDIDO, diario: { token: r.token, nome: r.nome, escolas: r.escolas ?? [], conectadoEm: new Date() } } });
    res.json({ conectado: true, nome: r.nome, escolas: r.escolas ?? [], contaUnida: unida });
  } catch (e) {
    // duas contas tentando o mesmo D.E.V ao mesmo tempo: o indice unico barra a segunda
    if ((e as { code?: number }).code === 11000) return res.status(409).json({ message: "Este D.E.V já está conectado a outra conta do I.A Prof." });
    if (e instanceof ErroDiario && e.status === 401) return res.status(400).json({ message: e.message });
    return tratarErro(res, req.usuarioId!, e);
  }
}

// O D.E.V conferiu CPF e senha: se outra conta do I.A Prof tem o mesmo CPF, e o mesmo professor.
// Junta a outra nesta (a que ele esta usando fica como principal; o teste continua de onde parou).
async function unirMesmoDev(usuarioId: string, h: string): Promise<string | null> {
  const outra = await contaComCpf(h, usuarioId);
  let r: Awaited<ReturnType<typeof ligarContas>> = null;
  if (outra && String(outra._id) !== usuarioId) r = await ligarContas(outra._id, usuarioId, "dev");
  // contas ligadas a esta que ainda guardam o mesmo D.E.V: o D.E.V fica so na principal (indice unico)
  await Usuario.updateMany({ diarioCpf: h, _id: { $ne: usuarioId }, contaPrincipal: usuarioId }, { $unset: { diarioCpf: 1 } });
  return r ? mascarar(r.antiga) : null;
}

// GET /api/diario/pedido -> o professor ja aprovou no D.E.V? (a tela pergunta a cada poucos segundos)
export async function situacaoPedido(req: Request, res: Response) {
  const u = await Usuario.findById(req.usuarioId).select("diarioPedido diarioCpf").lean();
  const ped = u?.diarioPedido;
  if (!ped?.id) return res.json({ status: "nenhum" });
  try {
    const r = await diario.pedido(ped.id);
    if (r.status === "aprovado" && r.token) {
      const h = ped.cpfHash!;
      // mesmas travas da conexao direta: 1 D.E.V por conta e cada D.E.V em uma conta so
      if (u?.diarioCpf && u.diarioCpf !== h) return res.status(409).json({ status: "erro", message: "Sua conta do I.A Prof já está ligada ao D.E.V de outro professor." });
      const unida = await unirMesmoDev(req.usuarioId!, h);
      await Usuario.updateOne(
        { _id: req.usuarioId },
        { $set: { diarioCpf: h, diarioSaiu: false, diarioPedido: SEM_PEDIDO, diario: { token: r.token, nome: r.nome ?? null, escolas: r.escolas ?? [], conectadoEm: new Date() } } }
      );
      return res.json({ status: "conectado", nome: r.nome ?? null, escolas: r.escolas ?? [], contaUnida: unida });
    }
    if (r.status === "pendente" && ped.expiraEm && ped.expiraEm.getTime() > Date.now()) return res.json({ status: "pendente", pedido: pedidoAberto(u) });
    // expirou, foi cancelado ou ja usado: limpa
    await Usuario.updateOne({ _id: req.usuarioId }, { $set: { diarioPedido: SEM_PEDIDO } });
    return res.json({ status: r.status === "cancelado" ? "cancelado" : "expirado" });
  } catch (e) {
    if ((e as { code?: number }).code === 11000) return res.status(409).json({ status: "erro", message: "Este D.E.V já está conectado a outra conta do I.A Prof." });
    if (e instanceof ErroDiario && e.status === 404) {
      await Usuario.updateOne({ _id: req.usuarioId }, { $set: { diarioPedido: SEM_PEDIDO } });
      return res.json({ status: "expirado" });
    }
    return tratarErro(res, req.usuarioId!, e);
  }
}

// DELETE /api/diario/pedido -> desiste do pedido (a janela some do D.E.V)
export async function cancelarPedido(req: Request, res: Response) {
  const u = await Usuario.findById(req.usuarioId).select("diarioPedido").lean();
  if (u?.diarioPedido?.id) await diario.cancelarPedido(u.diarioPedido.id).catch(() => {});
  await Usuario.updateOne({ _id: req.usuarioId }, { $set: { diarioPedido: SEM_PEDIDO } });
  res.json({ ok: true });
}

// DELETE /api/diario/conectar
export async function desconectar(req: Request, res: Response) {
  await Usuario.updateOne({ _id: req.usuarioId }, { $set: { diarioSaiu: true, diario: { token: null, nome: null, escolas: [], conectadoEm: null } } });
  res.json({ conectado: false });
}

// GET /api/diario/turmas?ano=2026
export async function turmas(req: Request, res: Response) {
  const token = await tokenDo(req.usuarioId!);
  if (!token) return res.status(409).json({ message: "Conecte sua conta do D.E.V.", reconectar: true });
  try {
    const r = await diario.turmas(token, typeof req.query.ano === "string" ? req.query.ano : undefined);
    res.json(r.turmas);
  } catch (e) {
    return tratarErro(res, req.usuarioId!, e);
  }
}

// GET /api/diario/verificar?turma=<id>&data=AAAA-MM-DD -> ja tem aula no Diario nesse dia? a data pode receber aula?
export async function verificar(req: Request, res: Response) {
  const turma = String(req.query.turma || "");
  const data = String(req.query.data || "");
  if (!/^[a-f0-9]{24}$/i.test(turma) || !/^\d{4}-\d{2}-\d{2}$/.test(data)) return res.status(400).json({ message: "Dados inválidos" });
  const token = await tokenDo(req.usuarioId!);
  if (!token) return res.status(409).json({ message: "Conecte sua conta do D.E.V.", reconectar: true });
  try {
    res.json(await diario.verificarAula(token, turma, data));
  } catch (e) {
    return tratarErro(res, req.usuarioId!, e);
  }
}

// POST /api/diario/enviar { registroId, modo? } -> grava a aula salva no Diario
const enviarSchema = z.object({
  registroId: z.string().regex(/^[a-f0-9]{24}$/i),
  modo: z.enum(["substituir", "juntar"]).nullish(),
});
export async function enviar(req: Request, res: Response) {
  const p = enviarSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ message: "Dados inválidos" });
  const token = await tokenDo(req.usuarioId!);
  if (!token) return res.status(409).json({ message: "Conecte sua conta do D.E.V.", reconectar: true });

  const reg = await RegistroAula.findOne({ _id: p.data.registroId, usuario: req.usuarioId });
  if (!reg) return res.status(404).json({ message: "Aula não encontrada" });
  if (!reg.diarioTurmaId) return res.status(400).json({ message: "Escolha a turma do D.E.V nesta aula antes de enviar." });

  try {
    const r = await diario.registrarAula(token, {
      id_turma: reg.diarioTurmaId,
      data: reg.data,
      descricao: reg.textoFinal,
      modo: p.data.modo ?? undefined,
    });
    reg.diarioEnviadoEm = new Date();
    reg.diarioRegistroId = r.id;
    await reg.save();
    res.json({ ok: true, acao: r.acao, enviadoEm: reg.diarioEnviadoEm });
  } catch (e) {
    return tratarErro(res, req.usuarioId!, e);
  }
}

// GET /api/diario/turmas/:id/alunos -> alunos, materias do professor e periodos da turma do D.E.V
export async function alunos(req: Request, res: Response) {
  if (!/^[a-f0-9]{24}$/i.test(req.params.id)) return res.status(400).json({ message: "Turma inválida" });
  const token = await tokenDo(req.usuarioId!);
  if (!token) return res.status(409).json({ message: "Conecte sua conta do D.E.V.", reconectar: true });
  try {
    res.json(await diario.alunos(token, req.params.id));
  } catch (e) {
    return tratarErro(res, req.usuarioId!, e);
  }
}

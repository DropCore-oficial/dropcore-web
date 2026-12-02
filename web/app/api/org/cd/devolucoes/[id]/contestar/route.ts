/**
 * POST /api/org/cd/devolucoes/[id]/contestar — equipe do CD contesta a devolução em nome do
 * fornecedor (defeito, produto errado, não recebeu nada) — a peça devolvida chega fisicamente
 * no CD da DropCore, não na casa do fornecedor, então quem vê a evidência de verdade é o
 * operador do CD. Mesma RPC/regras de /api/fornecedor/devolucoes/[id]/contestar (texto
 * obrigatório + evidências opcionais, trava a liberação automática de 72h), só muda a origem
 * da autenticação (ver requireCdFornecedorContext).
 */
import { NextResponse } from "next/server";
import { OrgAuthError, orgErrorHttpStatus, requireCdFornecedorContext } from "@/lib/apiOrgAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyAdminDevolucaoContestada } from "@/lib/notifyAdminDevolucaoContestada";
import { notifySellerPedidoAtencao } from "@/lib/notifySellerPedidoAtencao";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BUCKET = "disputas-evidencias";
const TIPOS_IMAGEM = ["image/jpeg", "image/png", "image/webp"];
const TIPOS_VIDEO = ["video/mp4", "video/quicktime", "video/webm"];
const TIPOS_PERMITIDOS = [...TIPOS_IMAGEM, ...TIPOS_VIDEO];
const TAMANHO_MAXIMO_IMAGEM = 5 * 1024 * 1024;
const TAMANHO_MAXIMO_VIDEO = 50 * 1024 * 1024;
const MAX_EVIDENCIAS = 6;

const EXTENSAO_POR_TIPO: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const formData = await req.formData().catch(() => null);
    const orgId = formData?.get("orgId")?.toString().trim() ?? "";
    const fornecedorId = formData?.get("fornecedorId")?.toString().trim() ?? "";
    if (!orgId || !fornecedorId) {
      return NextResponse.json({ error: "orgId e fornecedorId são obrigatórios." }, { status: 400 });
    }
    const ctx = await requireCdFornecedorContext(req, orgId, fornecedorId, "cd.devolucao.contestar");

    const { id } = await params;

    const texto = formData?.get("texto")?.toString().trim();
    if (!texto) {
      return NextResponse.json({ error: "Explique o que aconteceu." }, { status: 400 });
    }

    const arquivos = (formData?.getAll("evidencias") ?? []).filter((f): f is File => f instanceof File && f.size > 0);
    if (arquivos.length > MAX_EVIDENCIAS) {
      return NextResponse.json({ error: `Envie no máximo ${MAX_EVIDENCIAS} evidências.` }, { status: 400 });
    }

    const evidenciasPaths: string[] = [];
    for (let i = 0; i < arquivos.length; i++) {
      const file = arquivos[i];
      if (!TIPOS_PERMITIDOS.includes(file.type)) {
        return NextResponse.json({ error: "Tipo de arquivo inválido. Use JPEG, PNG, WebP, MP4, MOV ou WebM." }, { status: 400 });
      }
      const tamanhoMaximo = TIPOS_VIDEO.includes(file.type) ? TAMANHO_MAXIMO_VIDEO : TAMANHO_MAXIMO_IMAGEM;
      if (file.size > tamanhoMaximo) {
        return NextResponse.json({ error: `Arquivo muito grande (máx. ${Math.round(tamanhoMaximo / (1024 * 1024))} MB).` }, { status: 400 });
      }
      const ext = EXTENSAO_POR_TIPO[file.type];
      const path = `fornecedor-contestacao/${id}/evidencia-${i + 1}-${Date.now()}.${ext}`;
      const { error: uploadErr } = await supabaseAdmin.storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: true });
      if (uploadErr) {
        return NextResponse.json({ error: uploadErr.message }, { status: 500 });
      }
      evidenciasPaths.push(path);
    }

    const { data, error } = await supabaseAdmin
      .rpc("fn_devolucao_fornecedor_contestar", {
        p_ledger_id: id,
        p_fornecedor_id: ctx.fornecedor_id,
        p_texto: texto,
        p_evidencias_paths: evidenciasPaths.length ? evidenciasPaths : null,
      })
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const resultado = data as { ok: boolean; motivo: string | null } | null;
    if (!resultado?.ok) {
      return NextResponse.json({ error: resultado?.motivo ?? "Não foi possível registrar a contestação." }, { status: 400 });
    }

    const { data: ledgerRow } = await supabaseAdmin
      .from("financial_ledger")
      .select("org_id, seller_id, pedido_id, pedidos(marketplace_numero)")
      .eq("id", id)
      .maybeSingle<{
        org_id: string;
        seller_id: string | null;
        pedido_id: string | null;
        pedidos: { marketplace_numero: string | null } | null;
      }>();

    if (ledgerRow) {
      const { data: fornecedorRow } = await supabaseAdmin.from("fornecedores").select("nome").eq("id", ctx.fornecedor_id).maybeSingle();

      await Promise.all([
        notifyAdminDevolucaoContestada({
          org_id: ledgerRow.org_id,
          ledger_id: id,
          pedido_id: ledgerRow.pedido_id,
          marketplace_numero: ledgerRow.pedidos?.marketplace_numero ?? null,
          fornecedor_nome: fornecedorRow?.nome ?? null,
        }),
        ledgerRow.seller_id
          ? notifySellerPedidoAtencao({
              org_id: ledgerRow.org_id,
              seller_id: ledgerRow.seller_id,
              pedido_id: ledgerRow.pedido_id,
              tipo: "devolucao_contestada_fornecedor_seller",
              motivo: "O fornecedor contestou a devolução desse pedido — o admin vai revisar as evidências e decidir.",
            })
          : Promise.resolve(),
      ]);
    }

    return NextResponse.json({ ok: true, mensagem: "Contestação registrada. O admin vai revisar o caso." });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}

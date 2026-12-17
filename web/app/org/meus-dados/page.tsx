"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { DANGER_PREMIUM_TEXT_PRIMARY, SUCCESS_PREMIUM_TEXT_PRIMARY } from "@/lib/semanticPremium";
import { cn } from "@/lib/utils";

const MIN_SENHA = 6;

/**
 * "Meus dados" da equipe administrativa (owner/admin/operacional) — nome de exibição
 * (salvo em `user_metadata.full_name` do Supabase Auth, sem precisar de coluna/tabela nova)
 * e troca de senha (`supabaseBrowser.auth.updateUser`). Mesmo conceito de
 * `app/seller/meus-dados/page.tsx`, adaptado pro time interno.
 */
export default function OrgMeusDadosPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState<string | null>(null);

  const [nome, setNome] = useState("");
  const [salvandoNome, setSalvandoNome] = useState(false);
  const [erroNome, setErroNome] = useState<string | null>(null);
  const [nomeSalvo, setNomeSalvo] = useState(false);

  const [novaSenha, setNovaSenha] = useState("");
  const [confirmarSenha, setConfirmarSenha] = useState("");
  const [salvandoSenha, setSalvandoSenha] = useState(false);
  const [erroSenha, setErroSenha] = useState<string | null>(null);
  const [senhaAlterada, setSenhaAlterada] = useState(false);

  const [elegivelWhatsapp, setElegivelWhatsapp] = useState(false);
  const [telefone, setTelefone] = useState("");
  const [salvandoWhatsapp, setSalvandoWhatsapp] = useState(false);
  const [erroWhatsapp, setErroWhatsapp] = useState<string | null>(null);
  const [whatsappSalvo, setWhatsappSalvo] = useState(false);

  const carregar = useCallback(async () => {
    const { data } = await supabaseBrowser.auth.getSession();
    const user = data.session?.user;
    const token = data.session?.access_token;
    if (!user || !token) {
      router.replace("/login");
      return;
    }
    setEmail(user.email ?? null);
    const fullName = user.user_metadata?.full_name;
    setNome(typeof fullName === "string" ? fullName : "");

    const res = await fetch("/api/org/meus-dados", { headers: { Authorization: `Bearer ${token}` } });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.elegivel_whatsapp) {
      setElegivelWhatsapp(true);
      setTelefone(json.telefone ?? "");
    }

    setLoading(false);
  }, [router]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function salvarNome() {
    setErroNome(null);
    setNomeSalvo(false);
    if (!nome.trim()) {
      setErroNome("Informe um nome.");
      return;
    }
    setSalvandoNome(true);
    const { error } = await supabaseBrowser.auth.updateUser({ data: { full_name: nome.trim() } });
    setSalvandoNome(false);
    if (error) {
      setErroNome(error.message);
      return;
    }
    setNomeSalvo(true);
  }

  async function salvarSenha() {
    setErroSenha(null);
    setSenhaAlterada(false);
    if (novaSenha.length < MIN_SENHA) {
      setErroSenha(`A senha precisa ter pelo menos ${MIN_SENHA} caracteres.`);
      return;
    }
    if (novaSenha !== confirmarSenha) {
      setErroSenha("As senhas não coincidem.");
      return;
    }
    setSalvandoSenha(true);
    const { error } = await supabaseBrowser.auth.updateUser({ password: novaSenha });
    setSalvandoSenha(false);
    if (error) {
      setErroSenha(error.message);
      return;
    }
    setNovaSenha("");
    setConfirmarSenha("");
    setSenhaAlterada(true);
  }

  async function salvarWhatsapp() {
    setErroWhatsapp(null);
    setWhatsappSalvo(false);

    const { data } = await supabaseBrowser.auth.getSession();
    const token = data.session?.access_token;
    if (!token) {
      setErroWhatsapp("Sessão expirada. Atualize a página.");
      return;
    }

    setSalvandoWhatsapp(true);
    const res = await fetch("/api/org/meus-dados", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ telefone }),
    });
    const json = await res.json().catch(() => null);
    setSalvandoWhatsapp(false);

    if (!res.ok) {
      setErroWhatsapp(json?.error ?? "Erro ao salvar.");
      return;
    }
    setWhatsappSalvo(true);
  }

  if (loading) {
    return (
      <div className="dropcore-shell-6xl pt-6 pb-5 md:pb-7">
        <p className="text-sm text-[var(--muted)]">Carregando...</p>
      </div>
    );
  }

  return (
    <div className="dropcore-shell-6xl space-y-5 pt-6 pb-5 md:pb-7">
      <AdminPageHeader eyebrow="Operação" title="Meus dados" subtitle="Nome de exibição e senha de acesso da sua conta." />

      <section className="rounded-2xl border border-[var(--card-border)] bg-[var(--card)] shadow-sm divide-y divide-[var(--card-border)]">
        <div className="p-5 sm:p-6">
          <dl className="text-sm">
            <dt className="text-[var(--muted)]">E-mail</dt>
            <dd className="mt-0.5 font-medium text-[var(--foreground)]">{email ?? "—"}</dd>
          </dl>
        </div>

        <div className="p-5 sm:p-6">
          <p className="font-medium text-[var(--foreground)]">Nome de exibição</p>
          <p className="mt-0.5 text-xs text-[var(--muted)]">Aparece na sua dashboard e em telas internas — não muda seu e-mail de login.</p>
          <div className="mt-3 max-w-sm">
            <input
              value={nome}
              onChange={(e) => setNome(e.target.value)}
              placeholder="Seu nome"
              className="w-full rounded-md border border-[var(--card-border)] bg-[var(--card)] px-3 py-2 text-sm text-[var(--foreground)]"
            />
          </div>
          <div className="mt-3 flex items-center gap-3">
            <button
              type="button"
              onClick={() => void salvarNome()}
              disabled={salvandoNome || !nome.trim()}
              className="rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
            >
              {salvandoNome ? "Salvando..." : "Salvar nome"}
            </button>
            {erroNome ? <p className={cn(DANGER_PREMIUM_TEXT_PRIMARY, "text-xs")}>{erroNome}</p> : null}
            {nomeSalvo ? <p className={cn(SUCCESS_PREMIUM_TEXT_PRIMARY, "text-xs")}>Nome atualizado.</p> : null}
          </div>
        </div>

        <div className="p-5 sm:p-6">
          <p className="font-medium text-[var(--foreground)]">Trocar senha</p>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 sm:max-w-md">
            <input
              type="password"
              value={novaSenha}
              onChange={(e) => setNovaSenha(e.target.value)}
              placeholder="Nova senha"
              autoComplete="new-password"
              className="rounded-md border border-[var(--card-border)] bg-[var(--card)] px-3 py-2 text-sm text-[var(--foreground)]"
            />
            <input
              type="password"
              value={confirmarSenha}
              onChange={(e) => setConfirmarSenha(e.target.value)}
              placeholder="Confirmar nova senha"
              autoComplete="new-password"
              className="rounded-md border border-[var(--card-border)] bg-[var(--card)] px-3 py-2 text-sm text-[var(--foreground)]"
            />
          </div>
          <div className="mt-3 flex items-center gap-3">
            <button
              type="button"
              onClick={() => void salvarSenha()}
              disabled={salvandoSenha || !novaSenha || !confirmarSenha}
              className="rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
            >
              {salvandoSenha ? "Salvando..." : "Salvar nova senha"}
            </button>
            {erroSenha ? <p className={cn(DANGER_PREMIUM_TEXT_PRIMARY, "text-xs")}>{erroSenha}</p> : null}
            {senhaAlterada ? <p className={cn(SUCCESS_PREMIUM_TEXT_PRIMARY, "text-xs")}>Senha atualizada.</p> : null}
          </div>
        </div>

        {elegivelWhatsapp ? (
          <div className="p-5 sm:p-6">
            <p className="font-medium text-[var(--foreground)]">Alerta por WhatsApp</p>
            <p className="mt-0.5 text-xs text-[var(--muted)]">
              Alerta administrativo obrigatório (ex.: nota fiscal pendente, sync travado) — todo membro da equipe
              com telefone cadastrado recebe, sem opção de desativar.
            </p>
            <div className="mt-3 max-w-sm">
              <input
                value={telefone}
                onChange={(e) => setTelefone(e.target.value)}
                placeholder="(11) 98765-4321"
                className="w-full rounded-md border border-[var(--card-border)] bg-[var(--card)] px-3 py-2 text-sm text-[var(--foreground)]"
              />
            </div>
            <div className="mt-3 flex items-center gap-3">
              <button
                type="button"
                onClick={() => void salvarWhatsapp()}
                disabled={salvandoWhatsapp}
                className="rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
              >
                {salvandoWhatsapp ? "Salvando..." : "Salvar WhatsApp"}
              </button>
              {erroWhatsapp ? <p className={cn(DANGER_PREMIUM_TEXT_PRIMARY, "text-xs")}>{erroWhatsapp}</p> : null}
              {whatsappSalvo ? <p className={cn(SUCCESS_PREMIUM_TEXT_PRIMARY, "text-xs")}>Preferência salva.</p> : null}
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}

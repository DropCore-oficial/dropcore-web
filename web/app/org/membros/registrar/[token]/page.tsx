"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import {
  DropcoreAuthShell,
  AuthPasswordInput,
  authAlertErrorClass,
  authAlertSuccessClass,
  authPrimaryButtonClass,
  authShellPageClass,
} from "@/components/DropcoreAuthShell";

export default function OrgMembroRegisterPage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [orgNome, setOrgNome] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);

  const [senha, setSenha] = useState("");
  const [confirmar, setConfirmar] = useState("");
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [sucesso, setSucesso] = useState(false);

  useEffect(() => {
    if (!token) return;
    fetch(`/api/org/membros/invite/${token}`)
      .then((r) => r.json())
      .then((j) => {
        if (j?.ok) {
          setOrgNome(j.org_nome);
          setEmail(j.email);
        } else setTokenError(j?.error ?? "Convite inválido.");
      })
      .catch(() => setTokenError("Erro ao validar convite."))
      .finally(() => setLoading(false));
  }, [token]);

  async function registrar() {
    setFormError(null);
    if (senha.length < 6) {
      setFormError("Senha deve ter pelo menos 6 caracteres.");
      return;
    }
    if (senha !== confirmar) {
      setFormError("As senhas não coincidem.");
      return;
    }

    setSending(true);
    try {
      const res = await fetch(`/api/org/membros/invite/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ senha }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Erro ao criar conta.");

      const { error: loginErr } = await supabaseBrowser.auth.signInWithPassword({
        email: email!,
        password: senha,
      });
      if (loginErr) {
        setSucesso(true);
        return;
      }
      router.replace("/admin/cd");
    } catch (e: unknown) {
      setFormError(e instanceof Error ? e.message : "Erro inesperado.");
    } finally {
      setSending(false);
    }
  }

  if (loading) {
    return (
      <div className={authShellPageClass}>
        <p className="text-[var(--muted)] text-sm">Validando convite...</p>
      </div>
    );
  }

  if (tokenError) {
    return (
      <DropcoreAuthShell eyebrow="Convite" heading="Convite inválido">
        <div className={authAlertErrorClass}>{tokenError}</div>
      </DropcoreAuthShell>
    );
  }

  if (sucesso) {
    return (
      <DropcoreAuthShell eyebrow="Conta criada" heading="Tudo pronto!" description="Faça login para acessar o painel.">
        <div className={authAlertSuccessClass}>Sua conta foi criada com sucesso.</div>
        <button onClick={() => router.replace("/login")} className={authPrimaryButtonClass}>
          Ir para o login
        </button>
      </DropcoreAuthShell>
    );
  }

  return (
    <DropcoreAuthShell eyebrow="Convite" heading="Criar acesso de colaborador">
      <div className="mb-5 rounded-xl bg-[var(--surface-subtle)] border border-[var(--card-border)] px-4 py-3">
        <p className="text-xs text-[var(--muted)]">Convite de</p>
        <p className="text-[var(--foreground)] font-semibold mt-0.5">{orgNome}</p>
        <p className="text-[11px] text-[var(--muted)] mt-1.5">
          E-mail: <span className="font-medium text-[var(--foreground)]">{email}</span>
        </p>
      </div>

      <div className="space-y-4">
        <AuthPasswordInput value={senha} onChange={setSenha} placeholder="Mínimo 6 caracteres" />
        <AuthPasswordInput
          id="dropcore-auth-senha-confirmar"
          label="Confirmar senha"
          value={confirmar}
          onChange={setConfirmar}
          onEnter={registrar}
          placeholder="Repita a senha"
        />
      </div>

      {formError && <div className={authAlertErrorClass}>{formError}</div>}

      <button onClick={registrar} disabled={sending} className={authPrimaryButtonClass}>
        {sending ? "Criando conta..." : "Criar conta e entrar"}
      </button>
    </DropcoreAuthShell>
  );
}

/**
 * Corrige fn_org_membro_invite_aceitar: "column reference org_id is ambiguous" ao aceitar um
 * convite de colaborador (achado real 2026-12-01, testando o fluxo de convite ao vivo no
 * navegador — nunca tinha sido exercitado ponta a ponta antes).
 *
 * Causa raiz: RETURNS TABLE(..., org_id uuid) cria uma variável plpgsql chamada `org_id` no
 * escopo da função. A cláusula `on conflict (org_id, user_id)` é parseada pela gramática como
 * uma lista de identificadores de coluna — e o hook do plpgsql que resolve identificador
 * ambíguo entre variável e coluna dispara exatamente nessa lista, gerando o erro. Nenhuma
 * outra referência a org_id no corpo é afetada (todas já são qualificadas via v_invite.org_id).
 *
 * Fix: `#variable_conflict use_column` — diz ao plpgsql pra preferir a coluna da tabela sempre
 * que um identificador bate com variável E coluna ao mesmo tempo. É exatamente esse o caso
 * aqui (queremos a coluna, não a variável de saída), e não existe nenhuma outra colisão de
 * nome nesta função (conferido: colunas de org_member_invites/org_members não incluem "ok"
 * nem "motivo").
 */
create or replace function public.fn_org_membro_invite_aceitar(
  p_token text,
  p_user_id uuid
)
returns table(ok boolean, motivo text, org_id uuid)
language plpgsql
security definer
set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_invite public.org_member_invites%rowtype;
begin
  select * into v_invite from public.org_member_invites where token = p_token for update;

  if not found then
    return query select false, 'Convite não encontrado.'::text, null::uuid;
    return;
  end if;
  if v_invite.usado then
    return query select false, 'Este convite já foi usado.'::text, null::uuid;
    return;
  end if;
  if v_invite.expira_em <= now() then
    return query select false, 'Este convite expirou.'::text, null::uuid;
    return;
  end if;

  insert into public.org_members (org_id, user_id, role_base, pode_ver_dinheiro)
  values (v_invite.org_id, p_user_id, 'operacional', false)
  on conflict (org_id, user_id) do nothing;

  update public.org_member_invites set usado = true where id = v_invite.id;

  return query select true, null::text, v_invite.org_id;
end;
$function$;

revoke all on function public.fn_org_membro_invite_aceitar(text, uuid) from public, anon, authenticated;
grant execute on function public.fn_org_membro_invite_aceitar(text, uuid) to service_role;

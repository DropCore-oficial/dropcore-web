/** Peso mínimo plausível (kg) pra aceitar no cadastro/edição de produto — bloqueia salvar
 * com peso implausível em vez de só filtrar depois na hora de usar. */
export const PESO_KG_MIN_PLAUSIVEL = 0.01;

/** Peso máximo plausível (kg) pra embalagem dos nossos produtos — acima disso é quase
 * certeza de GRAMA digitada na coluna de quilo (caso real 2026-12-27: vestidos Consenso
 * com peso_kg=250 e kits=500 foram pro TikTok como 250/500 kg e ele recusou — limite
 * deles é 30 kg; o ML tinha aceitado o mesmo dado sem reclamar). 30 bate com o teto do
 * TikTok e nenhum produto real nosso chega perto. */
export const PESO_KG_MAX_PLAUSIVEL = 30;

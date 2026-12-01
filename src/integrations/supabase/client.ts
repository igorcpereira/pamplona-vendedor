// Cliente Supabase do app do vendedor.
//
// Por que lê do ambiente (IGO-943, 01/12/2026): o mesmo código passa a servir a
// dois sites. O de produção (projeto Vercel da `main`) e o de homologação, que o
// Igor mostra ao cliente e aponta para a branch de testes do Supabase. Cada
// projeto Vercel define VITE_SUPABASE_URL e VITE_SUPABASE_PUBLISHABLE_KEY.
//
// Sem as variáveis, valem os valores da produção, que eram os únicos até aqui:
// o site de produção não muda nada. O `.env` versionado também traz os da
// produção; no build do Vite, a variável definida no host (Vercel) vence o
// `.env`, e é assim que a homologação troca de banco.
//
// Este arquivo nasceu gerado pelo Lovable ("do not edit"). A edição é de
// propósito; se uma ferramenta o regenerar, ela volta a fixar a produção.
import { createClient } from '@supabase/supabase-js';
import type { Database } from './types';

const PRODUCAO_URL = "https://pukcbqfjzswqmjkhwzfk.supabase.co";
const PRODUCAO_PUBLISHABLE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InB1a2NicWZqenN3cW1qa2h3emZrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjIyNjE5MDcsImV4cCI6MjA3NzgzNzkwN30.147Wgo0GkUPgBjqhSATjNtTSSfZDfZHhBmlOUnTiFdU";

// URL e chave andam juntas: com só uma das duas definida, o cliente falaria com
// um banco usando a chave de outro, e o erro apareceria longe daqui. Nesse caso
// fica a produção inteira.
const URL_AMBIENTE = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const CHAVE_AMBIENTE = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
const doAmbiente = !!URL_AMBIENTE && !!CHAVE_AMBIENTE;

const SUPABASE_URL = doAmbiente ? URL_AMBIENTE! : PRODUCAO_URL;
const SUPABASE_PUBLISHABLE_KEY = doAmbiente ? CHAVE_AMBIENTE! : PRODUCAO_PUBLISHABLE_KEY;

// Import the supabase client like this:
// import { supabase } from "@/integrations/supabase/client";

export const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    storage: localStorage,
    persistSession: true,
    autoRefreshToken: true,
  }
});

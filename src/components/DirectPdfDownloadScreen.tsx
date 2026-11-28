import React, { useEffect, useState, useRef } from 'react';
import {
  CheckCircle,
  Download,
  FileText,
  Loader2,
  AlertTriangle,
  LogIn,
  Award,
  ShieldCheck
} from 'lucide-react';
import { FichaTCC } from '../types';
import { cloudStorageService } from '../services/cloudStorage';
import { FichaPreview } from './FichaPreview';
import { generatePdf } from '../utils/exportPdf';
import { generateDocx } from '../utils/exportDocx';

interface DirectPdfDownloadScreenProps {
  fichaId: string;
  token: string;
  onGoToLogin: () => void;
}

export const DirectPdfDownloadScreen: React.FC<DirectPdfDownloadScreenProps> = ({
  fichaId,
  token,
  onGoToLogin
}) => {
  const [ficha, setFicha] = useState<FichaTCC | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'downloading' | 'downloaded' | 'invalid'>('loading');
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [isExportingDocx, setIsExportingDocx] = useState(false);
  const autoTriggeredRef = useRef(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setStatus('loading');
      try {
        // Preload institutional logo if saved in cloud
        cloudStorageService.getInstitutionalLogo().catch(() => {});
        const found = await cloudStorageService.getFichaByIdAndToken(fichaId, token);
        if (!active) return;
        if (!found) {
          setStatus('invalid');
          return;
        }
        setFicha(found);
        setStatus('ready');
      } catch (err) {
        console.error('Erro ao carregar ficha para download direto:', err);
        if (active) setStatus('invalid');
      }
    };
    load();
    return () => {
      active = false;
    };
  }, [fichaId, token]);

  // Automatically trigger PDF download as soon as the approved ficha preview renders
  useEffect(() => {
    if (status === 'ready' && ficha && !autoTriggeredRef.current) {
      autoTriggeredRef.current = true;
      const timer = setTimeout(async () => {
        setStatus('downloading');
        setIsExportingPdf(true);
        try {
          await generatePdf('direct-approved-pdf-canvas', ficha);
          setStatus('downloaded');
        } catch (err) {
          console.error('Erro no download automático do PDF:', err);
          setStatus('ready');
        } finally {
          setIsExportingPdf(false);
        }
      }, 650);
      return () => clearTimeout(timer);
    }
  }, [status, ficha]);

  const handleManualDownloadPdf = async () => {
    if (!ficha || isExportingPdf) return;
    setIsExportingPdf(true);
    setStatus('downloading');
    try {
      await generatePdf('direct-approved-pdf-canvas', ficha);
      setStatus('downloaded');
    } catch (err) {
      console.error('Erro ao baixar PDF:', err);
      setStatus('ready');
    } finally {
      setIsExportingPdf(false);
    }
  };

  const handleManualDownloadDocx = async () => {
    if (!ficha || isExportingDocx) return;
    setIsExportingDocx(true);
    try {
      await generateDocx(ficha);
    } catch (err) {
      console.error('Erro ao baixar Word:', err);
    } finally {
      setIsExportingDocx(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#070C18] text-slate-100 flex flex-col font-sans">
      {/* Top Institutional Bar */}
      <header className="bg-[#0b1325] border-b border-slate-800 px-4 sm:px-6 py-4">
        <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center space-x-3">
            <div className="p-2 bg-emerald-950 border border-emerald-700/80 rounded-xl text-emerald-400">
              <Award className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-sm sm:text-base font-extrabold text-white tracking-tight">
                FAATESP • Download Oficial de Ficha de TCC
              </h1>
              <p className="text-[11px] text-slate-400">
                Faculdade Álvares de Azevedo — Documento homologado pelo Professor Orientador
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onGoToLogin}
            className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold rounded-xl border border-slate-700 transition-colors flex items-center space-x-1.5 cursor-pointer"
          >
            <LogIn className="w-3.5 h-3.5 text-blue-400" />
            <span>Acessar Sistema</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto p-4 sm:p-6 space-y-6">
        {status === 'loading' && (
          <div className="bg-[#0b1325] border border-slate-800 rounded-2xl p-10 text-center space-y-4 shadow-xl mt-8">
            <Loader2 className="w-10 h-10 text-emerald-400 animate-spin mx-auto" />
            <h2 className="text-lg font-extrabold text-white">
              Localizando sua Ficha de TCC Aprovada...
            </h2>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              Estamos validando o link exclusivo enviado no seu e-mail e preparando o PDF oficial com nota, parecer e assinatura digital.
            </p>
          </div>
        )}

        {status === 'invalid' && (
          <div className="bg-[#0b1325] border border-rose-500/40 rounded-2xl p-10 text-center space-y-4 shadow-xl mt-8 max-w-lg mx-auto">
            <div className="w-14 h-14 rounded-2xl bg-rose-950/90 border border-rose-700/80 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-7 h-7 text-rose-400" />
            </div>
            <h2 className="text-lg font-extrabold text-white">
              Link de Download Inválido ou Não Encontrado
            </h2>
            <p className="text-xs text-slate-300 leading-relaxed">
              Não foi possível validar o link direto desta ficha. Você pode acessar a plataforma normalmente com seu e-mail de aluno para visualizar e baixar seu PDF.
            </p>
            <button
              type="button"
              onClick={onGoToLogin}
              className="px-5 py-2.5 bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold rounded-xl shadow-lg transition-all inline-flex items-center space-x-2 cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              <span>Ir para Tela de Login</span>
            </button>
          </div>
        )}

        {ficha && status !== 'loading' && status !== 'invalid' && (
          <>
            {/* Status & Download Action Banner */}
            <div className="bg-gradient-to-r from-emerald-950/90 via-emerald-900/60 to-slate-900 border border-emerald-500/50 rounded-2xl p-5 sm:p-6 shadow-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
              <div className="space-y-1.5">
                <div className="inline-flex items-center space-x-2 px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/40 text-[11px] font-bold">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Ficha Oficial Validada</span>
                </div>
                <h2 className="text-lg sm:text-xl font-extrabold text-white">
                  {status === 'downloading'
                    ? 'Gerando e baixando seu PDF oficial...'
                    : status === 'downloaded'
                    ? '🎉 Download do PDF iniciado com sucesso!'
                    : 'Sua Ficha de TCC Aprovada está pronta!'}
                </h2>
                <p className="text-xs text-emerald-100/90 leading-relaxed max-w-2xl">
                  Aluno(a): <strong className="text-white">{ficha.nomeAluno}</strong>
                  {ficha.nota ? (
                    <>
                      {' '}• Nota Final: <strong className="text-amber-300">{ficha.nota}</strong>
                    </>
                  ) : null}
                  . Caso o download não tenha iniciado automaticamente no seu navegador, clique no botão ao lado.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0 w-full md:w-auto">
                <button
                  type="button"
                  disabled={isExportingPdf}
                  onClick={handleManualDownloadPdf}
                  className="flex-1 md:flex-none px-5 py-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs sm:text-sm font-extrabold rounded-xl shadow-lg transition-all flex items-center justify-center space-x-2 cursor-pointer"
                >
                  {isExportingPdf ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Gerando PDF...</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-4 h-4" />
                      <span>Baixar PDF da Ficha</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={isExportingDocx}
                  onClick={handleManualDownloadDocx}
                  className="px-4 py-3 bg-blue-950/90 hover:bg-blue-900 disabled:opacity-60 text-blue-200 border border-blue-700/80 text-xs font-bold rounded-xl transition-all flex items-center justify-center space-x-1.5 cursor-pointer"
                >
                  {isExportingDocx ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <FileText className="w-4 h-4 text-blue-400" />
                  )}
                  <span>Baixar Word</span>
                </button>
              </div>
            </div>

            {status === 'downloaded' && (
              <div className="p-3.5 bg-emerald-950/60 border border-emerald-700/60 rounded-xl text-xs text-emerald-200 flex items-center space-x-2">
                <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>
                  Verifique a pasta de <strong>Downloads</strong> do seu computador ou celular. Abaixo você também pode conferir a pré-visualização completa da sua ficha oficial.
                </span>
              </div>
            )}

            {/* Official A4 Preview (also serves as the exact capture target for generatePdf) */}
            <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-3 sm:p-6 overflow-x-auto shadow-2xl">
              <div className="mx-auto w-[794px] bg-white shadow-xl">
                <FichaPreview ficha={ficha} idToCapture="direct-approved-pdf-canvas" />
              </div>
            </div>
          </>
        )}
      </main>

      <footer className="bg-slate-900 text-slate-400 text-xs py-5 border-t border-slate-800 text-center">
        <p className="font-semibold text-slate-300">Project Maker - Faculdade Faatesp.</p>
        <p className="text-[11px] text-slate-400 mt-0.5">2026 - Todos os direitos reservados by Mister Roger</p>
      </footer>
    </div>
  );
};

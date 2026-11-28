import {
  collection,
  doc,
  getDocs,
  getDoc,
  setDoc,
  deleteDoc,
  writeBatch
} from 'firebase/firestore';
import { db } from './firebase';
import { FichaTCC, User, AccessLog } from '../types';
import { storageService, sortFichasDeterministically, cleanForStorage, isMarineuza, isFichaEmpty, normalizeStudentName } from './storage';

const FICHAS_COLLECTION = 'fichas';
const CONFIG_COLLECTION = 'systemConfig';
const ACCESS_LOGS_COLLECTION = 'accessLogs';

// In-memory cache and timestamp to strictly protect against repeated calls and respect Firestore read quota limits
let inMemoryFichasCache: FichaTCC[] = [];
let lastFetchTimestamp = 0;
const SINGLE_GET_COOLDOWN_MS = 25000; // 25 seconds cooldown between automatic Single Get queries

function sanitizeForFirestore(data: any): any {
  if (data === undefined) {
    return null;
  }
  if (data === null || typeof data !== 'object') {
    return data;
  }
  if (Array.isArray(data)) {
    return data.map((item) => sanitizeForFirestore(item));
  }
  const clean: Record<string, any> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) {
      clean[key] = sanitizeForFirestore(value);
    } else {
      clean[key] = null;
    }
  }
  return clean;
}

export function normalizePersonName(name?: string): string {
  if (!name) return '';
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // remove accents (é -> e)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, ''); // remove spaces and special characters
}

export const cloudStorageService = {
  /**
   * Single Get query from Firestore.
   * STRICTLY runs a single read per invocation.
   * Prohibits real-time listeners (onSnapshot) or automatic polling loops to ensure zero quota exhaustion.
   */
  async loadFichasSingleGet(forceFresh = false): Promise<FichaTCC[]> {
    const now = Date.now();
    if (!forceFresh && inMemoryFichasCache.length > 0 && (now - lastFetchTimestamp < SINGLE_GET_COOLDOWN_MS)) {
      return inMemoryFichasCache;
    }

    let firestoreFichas: FichaTCC[] = [];

    // 1. Single Get from Firestore
    try {
      const colRef = collection(db, FICHAS_COLLECTION);
      const snapshot = await getDocs(colRef);
      snapshot.forEach((docSnap) => {
        const raw = docSnap.data() as Partial<FichaTCC>;
        const fichaId = docSnap.id;
        const orientacoes = Array.isArray(raw.orientacoes) ? raw.orientacoes : [];

        const ficha: FichaTCC = {
          id: fichaId,
          tituloTrabalho: raw.tituloTrabalho || '',
          nomeAluno: raw.nomeAluno || '',
          curso: raw.curso || 'Licenciatura em Pedagogia',
          semestre: raw.semestre || '7º Semestre 2026/2',
          professorOrientador: raw.professorOrientador || 'Prof. Rogério Augusto',
          situacaoProblema: raw.situacaoProblema || '',
          hipotese: raw.hipotese || '',
          bibliografia: raw.bibliografia || '',
          orientacoes,
          nota: raw.nota !== undefined && raw.nota !== null ? String(raw.nota) : '',
          status: raw.status || 'em_andamento',
          dataCriacao: raw.dataCriacao || new Date().toISOString(),
          ultimaAtualizacao: raw.ultimaAtualizacao || new Date().toISOString(),
          usuarioId: raw.usuarioId || '',
          usuarioEmail: raw.usuarioEmail || '',
          parecerOrientador: raw.parecerOrientador || '',
          parecerAtendido: raw.parecerAtendido || false,
          dataParecer: raw.dataParecer || undefined,
          dataAtendimentoParecer: raw.dataAtendimentoParecer || undefined,
          arquivada: Boolean(raw.arquivada),
          dataArquivamento: raw.dataArquivamento || undefined,
          loteArquivamento: raw.loteArquivamento || undefined,
          arquivadaPor: raw.arquivadaPor || undefined,
          downloadToken: raw.downloadToken || undefined,
          assinaturaUrl: (raw.assinaturaUrl && raw.assinaturaUrl.length < 500) ? raw.assinaturaUrl : '',
          logoUrl: (raw.logoUrl && raw.logoUrl.length < 500) ? raw.logoUrl : ''
        };

        // Canonical mapping for Marineuza Lina de Souza
        if (isMarineuza(ficha)) {
          ficha.id = 'ficha-1790973147343-i0su';
          ficha.nomeAluno = 'Marineuza Lina de Souza';
          ficha.curso = 'Licenciatura em Pedagogia';
          ficha.tituloTrabalho = raw.tituloTrabalho || 'Apresentação da teoria de Emilia Ferreiro e sua relevância.';
          ficha.usuarioEmail = 'neuzasofia555@gmail.com';
        }

        // Only collect fichas with actual student content
        if (!isFichaEmpty(ficha)) {
          // If another Firestore document mapped to the same canonical ID, keep the newer / approved one!
          const existingIdx = firestoreFichas.findIndex((x) => x.id === ficha.id);
          if (existingIdx >= 0) {
            const prev = firestoreFichas[existingIdx];
            const prevTime = new Date(prev.ultimaAtualizacao || 0).getTime();
            const currTime = new Date(ficha.ultimaAtualizacao || 0).getTime();
            const currBetter =
              (ficha.status === 'aprovado' && prev.status !== 'aprovado') ||
              currTime > prevTime;
            if (currBetter) {
              firestoreFichas[existingIdx] = ficha;
            }
          } else {
            firestoreFichas.push(ficha);
          }
        }
      });
    } catch (err) {
      console.warn('Firestore Single Get notice (retrieving from persistent storage):', err);
    }

    const deletedIds = storageService.getDeletedFichaIds();
    firestoreFichas = firestoreFichas.filter((f) => !deletedIds.includes(f.id) && !isFichaEmpty(f));

    if (firestoreFichas.length > 0) {
      const sorted = sortFichasDeterministically(firestoreFichas);
      inMemoryFichasCache = sorted;
      lastFetchTimestamp = now;

      // Update localStorage cleanly (without oversize base64 images)
      try {
        localStorage.setItem('pm_faatesp_fichas', JSON.stringify(cleanForStorage(sorted)));
      } catch (e) {
        console.warn('LocalStorage save warning:', e);
      }

      // Sync server-side JSON in background
      try {
        fetch('/api/fichas/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fichas: cleanForStorage(sorted) })
        }).catch(() => {});
      } catch {}

      return sorted;
    }

    // 2. Fallback to server API
    try {
      const res = await fetch('/api/fichas');
      if (res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data.fichas) && data.fichas.length > 0) {
          const sorted = sortFichasDeterministically(data.fichas);
          inMemoryFichasCache = sorted;
          lastFetchTimestamp = now;
          return sorted;
        }
      }
    } catch {}

    // 3. Fallback to local storage / pre-registered canonical students
    const local = storageService.getFichas();
    inMemoryFichasCache = local;
    return local;
  },

  /**
   * Fetch all fichas (via Single Get or cached memory)
   */
  async getFichas(forceFresh = false): Promise<FichaTCC[]> {
    return this.loadFichasSingleGet(forceFresh);
  },

  /**
   * Fetch a single ficha directly by ID and validate its unique downloadToken
   * Used exclusively for the direct PDF download link sent in approval emails.
   */
  async getFichaByIdAndToken(fichaId: string, token: string): Promise<FichaTCC | null> {
    if (!fichaId || !token) return null;

    let candidate: FichaTCC | null = null;

    // 1. Direct single-doc Firestore lookup (1 read only, freshest cloud data)
    try {
      const ref = doc(db, FICHAS_COLLECTION, fichaId);
      const snap = await Promise.race([
        getDoc(ref),
        new Promise<null>((_, reject) => setTimeout(() => reject(new Error('Firestore getDoc timeout')), 6000))
      ]);
      if (snap && snap.exists()) {
        const raw = snap.data() as Partial<FichaTCC>;
        candidate = {
          id: snap.id,
          tituloTrabalho: raw.tituloTrabalho || '',
          nomeAluno: raw.nomeAluno || '',
          curso: raw.curso || 'Licenciatura em Pedagogia',
          semestre: raw.semestre || '7º Semestre 2026/2',
          professorOrientador: raw.professorOrientador || 'Prof. Rogério Augusto',
          situacaoProblema: raw.situacaoProblema || '',
          hipotese: raw.hipotese || '',
          bibliografia: raw.bibliografia || '',
          orientacoes: Array.isArray(raw.orientacoes) ? raw.orientacoes : [],
          nota: raw.nota !== undefined && raw.nota !== null ? String(raw.nota) : '',
          status: raw.status || 'em_andamento',
          dataCriacao: raw.dataCriacao || new Date().toISOString(),
          ultimaAtualizacao: raw.ultimaAtualizacao || new Date().toISOString(),
          usuarioId: raw.usuarioId || '',
          usuarioEmail: raw.usuarioEmail || '',
          parecerOrientador: raw.parecerOrientador || '',
          parecerAtendido: raw.parecerAtendido || false,
          dataParecer: raw.dataParecer || undefined,
          dataAtendimentoParecer: raw.dataAtendimentoParecer || undefined,
          arquivada: Boolean(raw.arquivada),
          dataArquivamento: raw.dataArquivamento || undefined,
          loteArquivamento: raw.loteArquivamento || undefined,
          arquivadaPor: raw.arquivadaPor || undefined,
          downloadToken: raw.downloadToken || undefined,
          assinaturaUrl: (raw.assinaturaUrl && raw.assinaturaUrl.length < 500) ? raw.assinaturaUrl : '',
          logoUrl: (raw.logoUrl && raw.logoUrl.length < 500) ? raw.logoUrl : ''
        };
      }
    } catch (err) {
      console.warn('Firestore direct lookup fallback:', err);
    }

    // 2. Fallback to backend API
    if (!candidate) {
      try {
        const res = await fetch('/api/fichas');
        if (res.ok) {
          const data = await res.json();
          if (data && Array.isArray(data.fichas)) {
            candidate = data.fichas.find((f: FichaTCC) => f.id === fichaId) || null;
          }
        }
      } catch {
        // ignore
      }
    }

    // 3. Fallback to local storage (same device)
    if (!candidate) {
      candidate = storageService.getFichaById(fichaId) || null;
    }

    if (!candidate || !candidate.downloadToken || candidate.downloadToken !== token) {
      return null;
    }

    return candidate;
  },

  /**
   * Save or update ficha directly in Firestore FIRST (with retry), plus local & background API sync.
   * Returns exact cloud sync confirmation so approvals can never fail silently.
   */
  async saveFicha(
    ficha: FichaTCC,
    options?: { isOrientador?: boolean }
  ): Promise<{ syncedToCloud: boolean; savedFicha: FichaTCC; error?: string }> {
    // CRITICAL: Block saving 100% empty ghost fichas to Firestore and database
    if (isFichaEmpty(ficha)) {
      return { syncedToCloud: false, savedFicha: ficha, error: 'Ficha vazia ignorada.' };
    }

    const isOrientador = Boolean(options?.isOrientador);
    const normSaveName = normalizeStudentName(ficha.nomeAluno);
    const existingMatch = !isOrientador && normSaveName.length > 5
      ? inMemoryFichasCache.find((f) => f.id !== ficha.id && normalizeStudentName(f.nomeAluno) === normSaveName)
      : null;

    const targetId = existingMatch ? existingMatch.id : (ficha.id || `ficha-${Date.now()}`);
    const nowIso = new Date().toISOString();

    const dataToSave: FichaTCC = isOrientador
      ? {
          ...ficha,
          id: targetId,
          ultimaAtualizacao: nowIso
        }
      : {
          ...(existingMatch || ficha),
          ...ficha,
          id: targetId,
          // Protect orientador's evaluation and archive status when a STUDENT saves:
          parecerOrientador: existingMatch?.parecerOrientador || ficha.parecerOrientador,
          nota: existingMatch?.nota || ficha.nota,
          status: existingMatch?.status && existingMatch.status !== 'rascunho' ? existingMatch.status : ficha.status,
          orientacoes: existingMatch?.orientacoes?.length ? existingMatch.orientacoes : ficha.orientacoes,
          arquivada: existingMatch?.arquivada ? true : Boolean(ficha.arquivada),
          dataArquivamento: existingMatch?.dataArquivamento || ficha.dataArquivamento,
          loteArquivamento: existingMatch?.loteArquivamento || ficha.loteArquivamento,
          arquivadaPor: existingMatch?.arquivadaPor || ficha.arquivadaPor,
          downloadToken: ficha.downloadToken || existingMatch?.downloadToken,
          ultimaAtualizacao: nowIso
        };

    // Update in-memory cache immediately
    const idx = inMemoryFichasCache.findIndex((f) => f.id === targetId);
    if (idx >= 0) {
      inMemoryFichasCache[idx] = dataToSave;
    } else {
      inMemoryFichasCache.unshift(dataToSave);
    }
    inMemoryFichasCache = sortFichasDeterministically(inMemoryFichasCache);
    lastFetchTimestamp = Date.now();

    // 1. Update local storage immediately
    storageService.saveFicha(dataToSave, { isOrientador });

    const cleanPayload = cleanForStorage([dataToSave])[0];
    const sanitized = sanitizeForFirestore(cleanPayload);

    // 2. Sync secondary server API purely in background (NEVER block Firestore write!)
    try {
      fetch('/api/fichas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cleanPayload)
      }).catch(() => {});
    } catch {
      // ignore background API sync error
    }

    // 3. CRITICAL: Write DIRECTLY to Firestore FIRST with generous timeout + 1 automatic retry
    const attemptFirestoreWrite = async (): Promise<void> => {
      const fichaDocRef = doc(db, FICHAS_COLLECTION, targetId);
      await Promise.race([
        setDoc(fichaDocRef, sanitized, { merge: true }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Tempo limite excedido ao gravar no Firestore')), 10000)
        )
      ]);
    };

    let syncedToCloud = false;
    let lastError: string | undefined;

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await attemptFirestoreWrite();
        syncedToCloud = true;
        lastError = undefined;
        break;
      } catch (e: any) {
        const msg = e?.message || 'Erro desconhecido ao gravar no Firestore';
        lastError = msg;
        console.warn(`Firestore write attempt ${attempt} failed for ${targetId}:`, e);
        if (attempt === 1) {
          await new Promise((r) => setTimeout(r, 600));
        }
      }
    }

    return {
      syncedToCloud,
      savedFicha: dataToSave,
      error: lastError
    };
  },

  /**
   * Delete ficha in server, Firestore and local
   */
  async deleteFicha(id: string): Promise<void> {
    inMemoryFichasCache = inMemoryFichasCache.filter((f) => f.id !== id);
    storageService.deleteFicha(id);

    try {
      await fetch(`/api/fichas/${id}`, { method: 'DELETE' });
    } catch (e) {
      console.warn('Server delete error:', e);
    }

    try {
      const fichaDocRef = doc(db, FICHAS_COLLECTION, id);
      await deleteDoc(fichaDocRef);
    } catch (e) {
      console.warn('Firestore delete note:', e);
    }
  },

  /**
   * Archive one or multiple fichas in bulk (individual or entire class/semester)
   */
  async archiveFichas(ids: string[], loteNome: string, professorName: string): Promise<FichaTCC[]> {
    if (!ids.length) return inMemoryFichasCache;
    const now = new Date().toISOString();
    const idSet = new Set(ids);
    const currentList = inMemoryFichasCache.length > 0 ? inMemoryFichasCache : storageService.getFichas();

    const modifiedFichas: FichaTCC[] = [];
    const nextList = currentList.map((f) => {
      if (!idSet.has(f.id)) return f;
      const updated: FichaTCC = {
        ...f,
        arquivada: true,
        dataArquivamento: now,
        loteArquivamento: loteNome.trim() || f.semestre || 'Arquivo Histórico',
        arquivadaPor: professorName || 'Professor Orientador',
        ultimaAtualizacao: now
      };
      modifiedFichas.push(updated);
      return updated;
    });

    inMemoryFichasCache = sortFichasDeterministically(nextList);
    storageService.saveFichasBulk(inMemoryFichasCache);

    if (modifiedFichas.length > 0) {
      // Sync backend API in background
      try {
        fetch('/api/fichas/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fichas: cleanForStorage(modifiedFichas) })
        }).catch(() => {});
      } catch {}

      // Atomic Firestore batch write (chunked by 400 to respect Firestore 500-op batch limit)
      try {
        const CHUNK_SIZE = 400;
        for (let i = 0; i < modifiedFichas.length; i += CHUNK_SIZE) {
          const chunk = modifiedFichas.slice(i, i + CHUNK_SIZE);
          const batch = writeBatch(db);
          chunk.forEach((f) => {
            const ref = doc(db, FICHAS_COLLECTION, f.id);
            const sanitized = sanitizeForFirestore(cleanForStorage([f])[0]);
            batch.set(ref, sanitized, { merge: true });
          });
          await Promise.race([
            batch.commit(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Firestore batch archive timeout')), 6000))
          ]);
        }
      } catch (e) {
        console.warn('Firestore batch archive note:', e);
      }
    }

    return inMemoryFichasCache;
  },

  /**
   * Restore one or multiple archived fichas back to the active workspace
   */
  async restoreFichas(ids: string[]): Promise<FichaTCC[]> {
    if (!ids.length) return inMemoryFichasCache;
    const now = new Date().toISOString();
    const idSet = new Set(ids);
    const currentList = inMemoryFichasCache.length > 0 ? inMemoryFichasCache : storageService.getFichas();

    const modifiedFichas: FichaTCC[] = [];
    const nextList = currentList.map((f) => {
      if (!idSet.has(f.id)) return f;
      const updated: FichaTCC = {
        ...f,
        arquivada: false,
        dataArquivamento: undefined,
        loteArquivamento: undefined,
        arquivadaPor: undefined,
        ultimaAtualizacao: now
      };
      modifiedFichas.push(updated);
      return updated;
    });

    inMemoryFichasCache = sortFichasDeterministically(nextList);
    storageService.saveFichasBulk(inMemoryFichasCache);

    if (modifiedFichas.length > 0) {
      try {
        fetch('/api/fichas/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fichas: cleanForStorage(modifiedFichas) })
        }).catch(() => {});
      } catch {}

      try {
        const CHUNK_SIZE = 400;
        for (let i = 0; i < modifiedFichas.length; i += CHUNK_SIZE) {
          const chunk = modifiedFichas.slice(i, i + CHUNK_SIZE);
          const batch = writeBatch(db);
          chunk.forEach((f) => {
            const ref = doc(db, FICHAS_COLLECTION, f.id);
            const sanitized = sanitizeForFirestore(cleanForStorage([f])[0]);
            batch.set(ref, sanitized, { merge: true });
          });
          await Promise.race([
            batch.commit(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Firestore batch restore timeout')), 6000))
          ]);
        }
      } catch (e) {
        console.warn('Firestore batch restore note:', e);
      }
    }

    return inMemoryFichasCache;
  },

  /**
   * Retrieve student ficha (from cloud single get or fallback)
   */
  async getStudentFicha(user: User): Promise<FichaTCC> {
    try {
      const all = await this.getFichas();

      // 0. Direct priority for Marineuza Lina de Souza (Pedagogia), using latest cloud state first
      if (isMarineuza(user)) {
        const cloudMarineuza = all.find((f) => isMarineuza(f));
        const target = cloudMarineuza || storageService.getStudentFicha(user);
        storageService.setActiveFichaId(target.id);
        return target;
      }
      const userEmailNorm = (user.email || '').trim().toLowerCase();
      const userId = user.id;

      // 1. Direct match by student email (strictly required)
      let found = all.find(
        (f) => f.usuarioEmail && f.usuarioEmail.trim().toLowerCase() === userEmailNorm
      );

      // 2. Direct match by student user ID
      if (!found) {
        found = all.find((f) => f.usuarioId === userId);
      }

      // 2.5 Option 2: Match by Normalized Student Name (Merge secondary emails to existing official ficha)
      if (!found && user.name && user.role === 'aluno') {
        const normName = normalizeStudentName(user.name);
        if (normName.length > 5) {
          found = all.find((f) => normalizeStudentName(f.nomeAluno) === normName);
          if (found) {
            found.usuarioEmail = user.email;
          }
        }
      }

      // 3. If orientador, return the active or default template
      if (!found && user.role === 'orientador') {
        found = all[0];
      }

      // 4. If still not found, create an in-memory draft for this student (DO NOT auto-save empty ficha)
      if (!found) {
        found = storageService.createNewFicha(user);
        found.usuarioEmail = user.email;
        found.usuarioId = user.id;
        if (user.role === 'orientador' && user.name) {
          found.nomeAluno = user.name;
        }
        // In-memory draft only: will ONLY be saved if student fills fields and clicks Salvar!
      }

      storageService.setActiveFichaId(found.id);
      return found;
    } catch {
      return storageService.getStudentFicha(user);
    }
  },

  /**
   * Institutional logo cloud sync
   */
  async saveInstitutionalLogo(logoUrl: string): Promise<void> {
    storageService.setInstitutionalLogo(logoUrl);
    try {
      const configDoc = doc(db, CONFIG_COLLECTION, 'main');
      await setDoc(configDoc, { institutionalLogo: logoUrl, updatedAt: new Date().toISOString() }, { merge: true });
    } catch (e) {
      console.error('Error saving institutional logo to cloud:', e);
    }
  },

  async getInstitutionalLogo(): Promise<string> {
    try {
      const configDoc = doc(db, CONFIG_COLLECTION, 'main');
      const snap = await getDoc(configDoc);
      if (snap.exists() && snap.data()?.institutionalLogo) {
        const logo = snap.data()!.institutionalLogo;
        localStorage.setItem('pm_faatesp_institutional_logo', logo);
        return logo;
      }
    } catch (e) {
      console.warn('Error getting cloud logo:', e);
    }
    return storageService.getInstitutionalLogo();
  },

  /**
   * Log user access into Firestore & Local
   */
  async logUserAccess(user: User, action: 'login' | 'logout'): Promise<void> {
    storageService.recordUserAccess(user);
    try {
      const logId = `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const logDoc = doc(db, ACCESS_LOGS_COLLECTION, logId);
      const now = new Date();
      const formattedDate =
        now.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' }) +
        ' às ' +
        now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

      const newLog: AccessLog = {
        id: logId,
        userId: user.id,
        userName: user.name,
        userEmail: user.email,
        role: user.role,
        timestamp: now.toISOString(),
        formattedDate,
        sessionCount: storageService.getUserAccessCount(user.email || user.id)
      };
      await setDoc(logDoc, { ...newLog, action });
    } catch (e) {
      console.warn('Access log cloud save failed:', e);
    }
  }
};

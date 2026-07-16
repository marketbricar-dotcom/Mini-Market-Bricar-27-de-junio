import React, { useState, useEffect, useMemo } from 'react';
import ExchangeRate from './components/ExchangeRate';
import Inventory from './components/Inventory';
import SalesSystem from './components/SalesSystem';
import Reports from './components/Reports';
import Credits from './components/Credits';
import AIAssistant from './components/AIAssistant';
import { Product, Sale } from './types';
import { supabaseService } from './services/supabaseService';

export interface SyncStatus {
  connected: boolean;
  sheetsConfigured: boolean; // Indica si las tablas de Supabase están listas y configuradas
  missingSheets: string[]; // Lista de tablas faltantes en Supabase
  loading: boolean;
  error?: string;
  dbType: 'Supabase' | 'None';
}

import { 
  LayoutDashboard, 
  ShoppingCart, 
  Package, 
  BrainCircuit, 
  Calculator, 
  Cloud, 
  CheckCircle, 
  AlertCircle, 
  Loader2, 
  X, 
  Copy, 
  RefreshCw,
  User
} from 'lucide-react';

const App: React.FC = () => {
  // --- Estados Persistentes (Caché local fallback) ---
  const [rate, setRate] = useState<number>(() => {
    const saved = localStorage.getItem('venstore_rate');
    return saved ? parseFloat(saved) : 36.5; // Tasa por defecto
  });

  const [inventory, setInventory] = useState<Product[]>(() => {
    const saved = localStorage.getItem('venstore_inventory');
    return saved ? JSON.parse(saved) : [];
  });

  const [sales, setSales] = useState<Sale[]>(() => {
    const saved = localStorage.getItem('venstore_sales');
    if (!saved) return [];
    try {
      const parsed: Sale[] = JSON.parse(saved);
      const oneYearAgo = Date.now() - 365 * 24 * 60 * 60 * 1000;
      return parsed.filter(s => s.timestamp >= oneYearAgo); // Retención de 1 año
    } catch {
      return [];
    }
  });

  const [activeTab, setActiveTab] = useState<'RATE' | 'INVENTORY' | 'SALES' | 'CREDITS' | 'REPORTS' | 'AI'>('SALES');

  const [criticalThreshold, setCriticalThreshold] = useState<number>(() => {
    const saved = localStorage.getItem('venstore_critical_threshold');
    return saved ? parseInt(saved, 10) : 5; // Stock crítico por defecto
  });

  const criticalProducts = useMemo(() => {
    return inventory.filter(p => p.stock <= criticalThreshold);
  }, [inventory, criticalThreshold]);

  // --- Estados de Sincronización de Base de Datos ---
  const [syncStatus, setSyncStatus] = useState<SyncStatus>({
    connected: false,
    sheetsConfigured: false,
    missingSheets: [],
    loading: true,
    dbType: 'None'
  });
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [backgroundSyncing, setBackgroundSyncing] = useState(false);

  // Referencias para evitar clausuras obsoletas (stale closures) en callbacks asíncronos
  const inventoryRef = React.useRef(inventory);
  const salesRef = React.useRef(sales);
  const rateRef = React.useRef(rate);
  const criticalThresholdRef = React.useRef(criticalThreshold);

  React.useEffect(() => {
    inventoryRef.current = inventory;
  }, [inventory]);

  React.useEffect(() => {
    salesRef.current = sales;
  }, [sales]);

  React.useEffect(() => {
    rateRef.current = rate;
  }, [rate]);

  React.useEffect(() => {
    criticalThresholdRef.current = criticalThreshold;
  }, [criticalThreshold]);

  // Estados para configuración manual de Supabase
  const [dbConfigUrl, setDbConfigUrl] = useState(() => supabaseService.getCredentials().url);
  const [dbConfigKey, setDbConfigKey] = useState(() => supabaseService.getCredentials().anonKey);
  const [saveSuccess, setSaveSuccess] = useState(false);

  const [rlsErrorState, setRlsErrorState] = useState<{ tableName: string; errorMsg: string } | null>(null);

  useEffect(() => {
    // Escuchar errores RLS (Row Level Security) de Supabase
    supabaseService.setRlsErrorListener((tableName, errorMsg) => {
      setRlsErrorState({ tableName, errorMsg });
    });
  }, []);

  const handleDbSaveAndConnect = () => {
    setRlsErrorState(null);
    supabaseService.updateCredentials(dbConfigUrl, dbConfigKey);
    setSaveSuccess(true);
    syncWithDatabase();
  };

  // --- Guardar en LocalStorage cada vez que cambien los estados ---
  useEffect(() => {
    localStorage.setItem('venstore_rate', rate.toString());
  }, [rate]);

  useEffect(() => {
    localStorage.setItem('venstore_inventory', JSON.stringify(inventory));
  }, [inventory]);

  useEffect(() => {
    localStorage.setItem('venstore_sales', JSON.stringify(sales));
  }, [sales]);

  useEffect(() => {
    localStorage.setItem('venstore_critical_threshold', criticalThreshold.toString());
  }, [criticalThreshold]);

  // --- Helpers de la cola de sincronización Offline ---
  const getPendingQueue = () => {
    try {
      return {
        sales: JSON.parse(localStorage.getItem('pending_sales') || '[]') as Sale[],
        saleDeletions: JSON.parse(localStorage.getItem('pending_sale_deletions') || '[]') as string[],
        products: JSON.parse(localStorage.getItem('pending_products') || '[]') as Product[],
        productDeletions: JSON.parse(localStorage.getItem('pending_product_deletions') || '[]') as string[],
        rate: localStorage.getItem('pending_rate') ? parseFloat(localStorage.getItem('pending_rate')!) : null,
        threshold: localStorage.getItem('pending_threshold') ? parseInt(localStorage.getItem('pending_threshold')!, 10) : null,
      };
    } catch {
      return { sales: [], saleDeletions: [], products: [], productDeletions: [], rate: null, threshold: null };
    }
  };

  const savePendingQueue = (queue: ReturnType<typeof getPendingQueue>) => {
    localStorage.setItem('pending_sales', JSON.stringify(queue.sales));
    localStorage.setItem('pending_sale_deletions', JSON.stringify(queue.saleDeletions));
    localStorage.setItem('pending_products', JSON.stringify(queue.products));
    localStorage.setItem('pending_product_deletions', JSON.stringify(queue.productDeletions));
    if (queue.rate !== null) localStorage.setItem('pending_rate', queue.rate.toString());
    else localStorage.removeItem('pending_rate');
    if (queue.threshold !== null) localStorage.setItem('pending_threshold', queue.threshold.toString());
    else localStorage.removeItem('pending_threshold');
  };

  // Mezcla datos locales pendientes con lo que viene de la nube
  const mergeDbAndLocalQueue = (dbRate: number, dbInventory: Product[], dbSales: Sale[], dbThreshold: number) => {
    const queue = getPendingQueue();
    
    // 1. Unificar ventas: excluir las eliminadas localmente, actualizar y agregar las nuevas pendientes
    let mergedSales = [...dbSales];
    if (queue.saleDeletions.length > 0) {
      mergedSales = mergedSales.filter(s => !queue.saleDeletions.includes(s.id));
    }
    queue.sales.forEach(qs => {
      const index = mergedSales.findIndex(s => s.id === qs.id);
      if (index >= 0) {
        mergedSales[index] = qs;
      } else {
        mergedSales.push(qs);
      }
    });

    // 2. Unificar inventario: excluir los eliminados localmente y actualizar los modificados
    let mergedInventory = [...dbInventory];
    if (queue.productDeletions.length > 0) {
      mergedInventory = mergedInventory.filter(p => !queue.productDeletions.includes(p.id));
    }
    queue.products.forEach(qp => {
      const index = mergedInventory.findIndex(p => p.id === qp.id);
      if (index >= 0) {
        mergedInventory[index] = qp;
      } else {
        mergedInventory.push(qp);
      }
    });

    const finalRate = queue.rate !== null ? queue.rate : dbRate;
    const finalThreshold = queue.threshold !== null ? queue.threshold : dbThreshold;

    return {
      rate: finalRate,
      inventory: mergedInventory,
      sales: mergedSales,
      threshold: finalThreshold
    };
  };

  // Sube todos los cambios pendientes acumulados localmente a Supabase
  const processSyncQueue = async (): Promise<boolean> => {
    if (!supabaseService.isEnabled()) return false;

    try {
      const conn = await supabaseService.checkConnection();
      if (!conn.success) return false;

      const queue = getPendingQueue();
      let queueModified = false;

      // 1. Sincronizar tasa de cambio
      if (queue.rate !== null) {
        const ok = await supabaseService.saveExchangeRate(queue.rate);
        if (ok) {
          queue.rate = null;
          queueModified = true;
        }
      }

      // 2. Sincronizar stock crítico
      if (queue.threshold !== null) {
        const ok = await supabaseService.saveCriticalThreshold(queue.threshold);
        if (ok) {
          queue.threshold = null;
          queueModified = true;
        }
      }

      // 3. Sincronizar eliminaciones de productos
      if (queue.productDeletions.length > 0) {
        const remaining: string[] = [];
        for (const id of queue.productDeletions) {
          const ok = await supabaseService.deleteProduct(id);
          if (!ok) remaining.push(id);
        }
        if (remaining.length !== queue.productDeletions.length) {
          queue.productDeletions = remaining;
          queueModified = true;
        }
      }

      // 4. Sincronizar productos nuevos/actualizados
      if (queue.products.length > 0) {
        const remaining: Product[] = [];
        for (const prod of queue.products) {
          const ok = await supabaseService.saveProduct(prod, false);
          if (!ok) remaining.push(prod);
        }
        if (remaining.length !== queue.products.length) {
          queue.products = remaining;
          queueModified = true;
        }
      }

      // 5. Sincronizar eliminaciones de ventas
      if (queue.saleDeletions.length > 0) {
        const remaining: string[] = [];
        for (const id of queue.saleDeletions) {
          const ok = await supabaseService.deleteSale(id);
          if (!ok) remaining.push(id);
        }
        if (remaining.length !== queue.saleDeletions.length) {
          queue.saleDeletions = remaining;
          queueModified = true;
        }
      }

      // 6. Sincronizar ventas y abonos
      if (queue.sales.length > 0) {
        const remaining: Sale[] = [];
        for (const sale of queue.sales) {
          const ok = await supabaseService.saveSale(sale, inventoryRef.current);
          if (!ok) remaining.push(sale);
        }
        if (remaining.length !== queue.sales.length) {
          queue.sales = remaining;
          queueModified = true;
        }
      }

      if (queueModified) {
        savePendingQueue(queue);
      }

      const freshQueue = getPendingQueue();
      const allDone = freshQueue.sales.length === 0 &&
                      freshQueue.saleDeletions.length === 0 &&
                      freshQueue.products.length === 0 &&
                      freshQueue.productDeletions.length === 0 &&
                      freshQueue.rate === null &&
                      freshQueue.threshold === null;

      return allDone;
    } catch (err) {
      console.error('Error al procesar la cola de sincronización:', err);
      return false;
    }
  };

  // Dispara la sincronización en segundo plano con pequeña pausa para permitir re-renders
  const triggerBackgroundSync = () => {
    if (backgroundSyncing) return;
    setBackgroundSyncing(true);
    setTimeout(async () => {
      try {
        const allDone = await processSyncQueue();
        if (allDone) {
          // Si todo se subió correctamente, traemos el estado fresco consolidado desde la nube
          const dbRate = await supabaseService.fetchExchangeRate(rateRef.current);
          const dbInventory = await supabaseService.fetchInventory();
          const dbSales = await supabaseService.fetchSales();
          const dbThreshold = await supabaseService.fetchCriticalThreshold(criticalThresholdRef.current);

          setRate(dbRate);
          setInventory(dbInventory);
          setSales(dbSales);
          setCriticalThreshold(dbThreshold);

          setSyncStatus({
            connected: true,
            sheetsConfigured: true,
            missingSheets: [],
            loading: false,
            dbType: 'Supabase'
          });
        } else {
          // Hubo fallos de red o de permisos (RLS). Mantenemos estado local y advertimos
          try {
            const dbRate = await supabaseService.fetchExchangeRate(rateRef.current);
            const dbInventory = await supabaseService.fetchInventory();
            const dbSales = await supabaseService.fetchSales();
            const dbThreshold = await supabaseService.fetchCriticalThreshold(criticalThresholdRef.current);

            const merged = mergeDbAndLocalQueue(dbRate, dbInventory, dbSales, dbThreshold);
            setRate(merged.rate);
            setInventory(merged.inventory);
            setSales(merged.sales);
            setCriticalThreshold(merged.threshold);
          } catch (e) {
            console.warn('Sincronización en segundo plano trabajando sin conexión:', e);
          }

          setSyncStatus(prev => ({
            ...prev,
            connected: false,
            sheetsConfigured: true,
            loading: false,
            error: 'Hay transacciones guardadas localmente pendientes de sincronizar.'
          }));
        }
      } catch (err) {
        console.warn('La sincronización asíncrona falló:', err);
      } finally {
        setBackgroundSyncing(false);
      }
    }, 100);
  };

  // --- Sincronizar al iniciar o al hacer clic manual ---
  const syncWithDatabase = async () => {
    setRlsErrorState(null);
    setSyncStatus(prev => ({ ...prev, loading: true, error: undefined }));
    try {
      if (supabaseService.isEnabled()) {
        const conn = await supabaseService.checkConnection();
        if (conn.success) {
          // 1. Sincronizar cola local pendiente primero
          const allProcessed = await processSyncQueue();
          
          // 2. Traer el estado fresco de Supabase
          const dbRate = await supabaseService.fetchExchangeRate(rate);
          const dbInventory = await supabaseService.fetchInventory();
          const dbSales = await supabaseService.fetchSales();
          const dbThreshold = await supabaseService.fetchCriticalThreshold(criticalThreshold);

          // 3. Unificar base de datos con cualquier cambio local residual
          const merged = mergeDbAndLocalQueue(dbRate, dbInventory, dbSales, dbThreshold);

          setRate(merged.rate);
          setInventory(merged.inventory);
          setSales(merged.sales);
          setCriticalThreshold(merged.threshold);
          
          setSyncStatus({
            connected: true,
            sheetsConfigured: true,
            missingSheets: [],
            loading: false,
            dbType: 'Supabase',
            error: allProcessed ? undefined : 'Hay transacciones pendientes que no se pudieron sincronizar por políticas RLS o error de red.'
          });
        } else if (conn.isOffline) {
          // Modo sin conexión. No sobreescribir datos locales con vacíos, simplemente activar el "Modo Local"
          setSyncStatus({
            connected: false,
            sheetsConfigured: true,
            missingSheets: [],
            loading: false,
            error: 'Trabajando sin conexión (Modo Offline). Los datos se guardan en el navegador y se sincronizarán al recuperar internet.',
            dbType: 'Supabase'
          });
        } else {
          // Tablas incompletas o error en la base de datos
          setSyncStatus({
            connected: true,
            sheetsConfigured: false,
            missingSheets: conn.missingTables,
            loading: false,
            error: conn.error || 'Estructura de tablas incompleta en Supabase',
            dbType: 'Supabase'
          });
        }
      } else {
        setSyncStatus({
          connected: false,
          sheetsConfigured: false,
          missingSheets: ['config', 'products', 'sales'],
          loading: false,
          error: 'Credenciales de Supabase no configuradas o incompletas.',
          dbType: 'Supabase'
        });
      }
    } catch (err: any) {
      setSyncStatus({
        connected: false,
        sheetsConfigured: false,
        missingSheets: [],
        loading: false,
        error: err?.message || 'Fallo al conectar con Supabase',
        dbType: 'Supabase'
      });
    }
  };

  useEffect(() => {
    syncWithDatabase();
  }, []);

  // --- Manejadores de Operaciones (Mutaciones con Sync dinámico automático) ---

  const handleAddProduct = async (product: Product) => {
    setInventory(prev => [...prev, product]);

    const queue = getPendingQueue();
    queue.products = [...queue.products.filter(p => p.id !== product.id), product];
    savePendingQueue(queue);

    triggerBackgroundSync();
  };

  const handleUpdateProduct = async (product: Product) => {
    setInventory(prev => prev.map(p => p.id === product.id ? product : p));

    const queue = getPendingQueue();
    queue.products = [...queue.products.filter(p => p.id !== product.id), product];
    savePendingQueue(queue);

    triggerBackgroundSync();
  };

  const handleDeleteProduct = async (id: string) => {
    setInventory(prev => prev.filter(p => p.id !== id));

    const queue = getPendingQueue();
    queue.products = queue.products.filter(p => p.id !== id);
    if (!queue.productDeletions.includes(id)) {
      queue.productDeletions.push(id);
    }
    savePendingQueue(queue);

    triggerBackgroundSync();
  };

  const handleUpdateRate = async (newRate: number) => {
    setRate(newRate);

    const queue = getPendingQueue();
    queue.rate = newRate;
    savePendingQueue(queue);

    triggerBackgroundSync();
  };

  const handleUpdateCriticalThreshold = async (newThreshold: number) => {
    setCriticalThreshold(newThreshold);

    const queue = getPendingQueue();
    queue.threshold = newThreshold;
    savePendingQueue(queue);

    triggerBackgroundSync();
  };

  // Registra ventas normales, créditos y abonos/liquidaciones
  const handleProcessSale = async (saleOrSales: Sale | Sale[], updatedInventory: Product[]) => {
    const salesList = Array.isArray(saleOrSales) ? saleOrSales : [saleOrSales];
    const oneYearAgo = Date.now() - 365 * 24 * 60 * 60 * 1000;
    setSales(prev => [...prev.filter(s => s.timestamp >= oneYearAgo), ...salesList]);
    setInventory(updatedInventory);

    const queue = getPendingQueue();
    
    // Agregar ventas a la cola
    for (const sale of salesList) {
      queue.sales = [...queue.sales.filter(s => s.id !== sale.id), sale];
    }

    // Agregar stocks de productos involucrados en la venta a la cola para actualizar en Supabase
    for (const sale of salesList) {
      for (const item of sale.items) {
        if (!item.isManual && item.productId) {
          const prod = updatedInventory.find(p => p.id === item.productId);
          if (prod) {
            queue.products = [...queue.products.filter(p => p.id !== prod.id), prod];
          }
        }
      }
    }

    savePendingQueue(queue);
    triggerBackgroundSync();
  };

  // Elimina una venta (restando o devolviendo stocks automáticamente si aplica)
  const handleDeleteSale = async (saleId: string) => {
    const saleToDelete = sales.find(s => s.id === saleId);
    if (!saleToDelete) return;

    // Calcular inventario restaurado
    const updatedInventory = [...inventory];
    if (saleToDelete.items && Array.isArray(saleToDelete.items)) {
      saleToDelete.items.forEach(item => {
        if (!item.isManual && item.productId) {
          const idx = updatedInventory.findIndex(p => p.id === item.productId);
          if (idx !== -1) {
            updatedInventory[idx] = {
              ...updatedInventory[idx],
              stock: updatedInventory[idx].stock + item.quantity
            };
          }
        }
      });
    }

    setSales(prev => prev.filter(s => s.id !== saleId));
    setInventory(updatedInventory);

    const queue = getPendingQueue();
    
    queue.sales = queue.sales.filter(s => s.id !== saleId);
    if (!queue.saleDeletions.includes(saleId)) {
      queue.saleDeletions.push(saleId);
    }

    // Agregar productos actualizados a la cola
    if (saleToDelete.items && Array.isArray(saleToDelete.items)) {
      for (const item of saleToDelete.items) {
        if (!item.isManual && item.productId) {
          const prod = updatedInventory.find(p => p.id === item.productId);
          if (prod) {
            queue.products = [...queue.products.filter(p => p.id !== prod.id), prod];
          }
        }
      }
    }

    savePendingQueue(queue);
    triggerBackgroundSync();
  };

  const handleUpdateSale = async (updatedSale: Sale) => {
    setSales(prev => prev.map(s => s.id === updatedSale.id ? updatedSale : s));

    const queue = getPendingQueue();
    queue.sales = [...queue.sales.filter(s => s.id !== updatedSale.id), updatedSale];
    savePendingQueue(queue);

    triggerBackgroundSync();
  };

  // Helper para copiar texto al portapapeles
  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    alert('¡Copiado al portapapeles! Listo para pegar en el editor SQL de Supabase.');
  };

  const NavButton = ({ id, label, icon: Icon, active, badge }: { id: string, label: string, icon: any, active: boolean, badge?: React.ReactNode }) => (
    <button
      onClick={() => setActiveTab(id as any)}
      className={`px-4 py-2 rounded-xl text-sm font-bold transition-all flex items-center gap-2 border select-none relative ${
        active 
          ? 'bg-indigo-950 text-white border-indigo-950 shadow-md' 
          : 'bg-white text-indigo-950 hover:bg-violet-50/50 border-violet-100/85'
      }`}
    >
      <Icon className="w-4 h-4 text-violet-600" />
      <span>{label}</span>
      {badge}
    </button>
  );

  return (
    <div className="min-h-screen bg-violet-50/30 text-indigo-950 font-sans">
      <div className="max-w-7xl mx-auto px-4 py-6">
        
        {/* Encabezado Principal */}
        <header className="mb-6 flex flex-col md:flex-row justify-between items-center bg-white p-6 rounded-2xl border border-violet-100/70 shadow-sm gap-4">
          <div className="text-center md:text-left">
            <h1 className="text-3xl font-black text-indigo-950 tracking-tight">
              MINI MARKET BRICAR
            </h1>
            <p className="text-slate-500 text-sm mt-1">
               Sistema de Gestión de Inventario y Ventas (Sincronizado con Supabase)
            </p>
          </div>

          {/* Widget del Estado de Sincronización */}
          <div className="flex items-center gap-2">
            {syncStatus.loading ? (
              <div className="flex items-center gap-2 bg-blue-50 text-blue-700 px-3 py-1.5 rounded-full text-xs font-semibold border border-blue-100">
                <Loader2 className="w-4 h-4 animate-spin" />
                Conectando bdd...
              </div>
            ) : syncStatus.sheetsConfigured ? (
              <button 
                onClick={() => syncWithDatabase()}
                className="flex items-center gap-2 bg-emerald-50 text-emerald-700 px-3 py-1.5 rounded-full text-xs font-semibold border border-emerald-100 hover:bg-emerald-100 transition-colors"
                title="Supabase Sincronizado. Clic para forzar recarga."
              >
                <CheckCircle className="w-4 h-4 text-emerald-500" />
                Supabase Activo
                {backgroundSyncing && <RefreshCw className="w-3 h-3 animate-spin text-emerald-600" />}
              </button>
            ) : (
              <button
                onClick={() => setShowSyncModal(true)}
                className="flex items-center gap-2 bg-amber-50 text-amber-700 px-3 py-1.5 rounded-full text-xs font-semibold border border-amber-100 hover:bg-amber-100 transition-colors"
              >
                <AlertCircle className="w-4 h-4 text-amber-500" />
                Configurar Supabase
              </button>
            )}

            {!syncStatus.loading && !syncStatus.connected && (
              <button
                onClick={() => syncWithDatabase()}
                className="flex items-center gap-2 bg-rose-50 text-rose-700 px-3 py-1.5 rounded-full text-xs font-semibold border border-rose-100 hover:bg-rose-100 transition-colors animate-pulse"
                title="No se pudo establecer conexión. Haga clic para intentar de nuevo."
              >
                <Cloud className="w-4 h-4" />
                Modo Local (Reconectar)
              </button>
            )}
          </div>
        </header>

        {/* Banner de Advertencia de Estructura de Tablas Faltante */}
        {!syncStatus.loading && syncStatus.connected && !syncStatus.sheetsConfigured && (
          <div className="mb-6 bg-amber-50 border border-amber-200 rounded-xl p-4 flex flex-col md:flex-row justify-between items-center gap-3">
            <div className="flex items-center gap-3">
              <AlertCircle className="w-6 h-6 text-amber-600 shrink-0" />
              <div>
                <h4 className="font-bold text-amber-900 text-sm">
                  Falta Configurar Tablas en Supabase
                </h4>
                <p className="text-amber-700 text-xs mt-0.5">
                  Conectado correctamente a Supabase, pero tu base de datos necesita las tablas: 
                  <span className="font-semibold text-amber-950"> {syncStatus.missingSheets.join(', ')}</span> con la estructura requerida.
                </p>
              </div>
            </div>
            <button
              onClick={() => setShowSyncModal(true)}
              className="bg-amber-600 text-white hover:bg-amber-700 transition-colors px-4 py-2 rounded-lg text-xs font-bold shrink-0 shadow-sm"
            >
              Ver Instrucciones de Configuración
            </button>
          </div>
        )}

        {/* Banner de Advertencia de Violación de Políticas RLS */}
        {rlsErrorState && (
          <div className="mb-6 bg-rose-50 border border-rose-200 rounded-xl p-5 shadow-sm transition-all duration-300">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
              <div className="flex items-start gap-3 col-span-2">
                <div className="bg-rose-100 p-2 rounded-lg text-rose-700 shrink-0">
                  <AlertCircle className="w-6 h-6" />
                </div>
                <div>
                  <h4 className="font-bold text-rose-950 text-base flex items-center gap-2">
                    ⚠️ Error de Seguridad de Supabase (Políticas RLS Activas)
                  </h4>
                  <p className="text-rose-700 text-xs mt-1 leading-relaxed max-w-3xl">
                    Tu base de datos de Supabase rechazó la escritura en la tabla <strong className="text-rose-900">"{rlsErrorState.tableName}"</strong> debido a que tiene <strong>Row Level Security (RLS)</strong> activado pero carece de políticas de acceso público o anónimo. Conéctate a tu panel de Supabase y arregla este problema ejecutando el script de corrección.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2.5 shrink-0 w-full md:w-auto">
                <button
                  onClick={() => {
                    copyToClipboard(`-- Ejecuta esto en el SQL Editor de Supabase para arreglar el error RLS
ALTER TABLE config DISABLE ROW LEVEL SECURITY;
ALTER TABLE products DISABLE ROW LEVEL SECURITY;
ALTER TABLE sales DISABLE ROW LEVEL SECURITY;

-- OPTATIVO: Si prefieres políticas explícitas en vez de desactivar RLS:
-- DROP POLICY IF EXISTS "Permitir todo a anon en config" ON config;
-- CREATE POLICY "Permitir todo a anon en config" ON config FOR ALL TO anon USING (true) WITH CHECK (true);
-- DROP POLICY IF EXISTS "Permitir todo a anon en products" ON products;
-- CREATE POLICY "Permitir todo a anon en products" ON products FOR ALL TO anon USING (true) WITH CHECK (true);
-- DROP POLICY IF EXISTS "Permitir todo a anon en sales" ON sales;
-- CREATE POLICY "Permitir todo a anon en sales" ON sales FOR ALL TO anon USING (true) WITH CHECK (true);`);
                  }}
                  className="w-full md:w-auto bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs px-4 py-2.5 rounded-lg transition-colors shadow-sm flex items-center justify-center gap-1.5"
                >
                  <Copy className="w-4 h-4" /> Copiar SQL de Solución
                </button>
                <button
                  onClick={() => setRlsErrorState(null)}
                  className="w-full md:w-auto bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs px-3 py-2.5 rounded-lg transition-colors flex items-center justify-center"
                >
                  Ocultar Error
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Barra de Navegación */}
        <div className="flex flex-wrap justify-center gap-3 mb-8">
            <NavButton id="RATE" label="Calculadora Tasa" icon={Calculator} active={activeTab === 'RATE'} />
            <NavButton 
              id="INVENTORY" 
              label="Inventario" 
              icon={Package} 
              active={activeTab === 'INVENTORY'} 
              badge={criticalProducts.length > 0 ? (
                <span className="bg-rose-500 text-white text-[10px] px-1.5 py-0.5 rounded-full font-black animate-pulse">
                  {criticalProducts.length}
                </span>
              ) : undefined}
            />
            <NavButton id="SALES" label="Ventas" icon={ShoppingCart} active={activeTab === 'SALES'} />
            <NavButton id="CREDITS" label="Créditos" icon={User} active={activeTab === 'CREDITS'} />
            <NavButton id="REPORTS" label="Reportes" icon={LayoutDashboard} active={activeTab === 'REPORTS'} />
            <NavButton id="AI" label="Asistente IA" icon={BrainCircuit} active={activeTab === 'AI'} />
        </div>

        {/* Contenido Dinámico */}
        <div className="animate-fade-in-up">
            {activeTab === 'RATE' && (
                <ExchangeRate rate={rate} onUpdateRate={handleUpdateRate} />
            )}

            {activeTab === 'INVENTORY' && (
                <Inventory 
                  inventory={inventory} 
                  onAddProduct={handleAddProduct}
                  onUpdateProduct={handleUpdateProduct}
                  onDeleteProduct={handleDeleteProduct}
                  rate={rate} 
                  criticalThreshold={criticalThreshold}
                  onUpdateCriticalThreshold={handleUpdateCriticalThreshold}
                />
            )}

            {activeTab === 'SALES' && (
                <SalesSystem inventory={inventory} rate={rate} onProcessSale={handleProcessSale} />
              )}

            {activeTab === 'CREDITS' && (
                <Credits 
                  sales={sales} 
                  rate={rate} 
                  onProcessSale={handleProcessSale} 
                  inventory={inventory} 
                  onDeleteSale={handleDeleteSale}
                  onUpdateSale={handleUpdateSale}
                />
            )}

            {activeTab === 'REPORTS' && (
                <Reports 
                  sales={sales} 
                  onRefreshData={syncWithDatabase} 
                  criticalThreshold={criticalThreshold}
                  inventory={inventory}
                  onGoToInventory={() => setActiveTab('INVENTORY')}
                  onDeleteSale={handleDeleteSale}
                  onUpdateSale={handleUpdateSale}
                />
            )}

            {activeTab === 'AI' && (
                <AIAssistant storeData={{ exchangeRate: rate, inventory, sales }} />
            )}
        </div>
      </div>

      {/* --- Modal de Configuración Supabase --- */}
      {showSyncModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl flex flex-col p-6 animate-fade-in animate-scale">
            
            {/* Cabecera del Modal */}
            <div className="flex justify-between items-center mb-4 pb-3 border-b border-slate-100 font-sans">
              <div className="flex items-center gap-2">
                <Cloud className="w-6 h-6 text-indigo-600" />
                <h3 className="text-xl font-bold text-slate-900">
                  Configuración de Base de Datos Supabase
                </h3>
              </div>
              <button 
                onClick={() => setShowSyncModal(false)}
                className="p-1 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-600 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Contenido del Modal */}
            <div className="flex-1 space-y-4 text-slate-600 text-sm leading-relaxed overflow-y-auto font-sans">
              
              {/* Formulario de credenciales */}
              <div className="bg-slate-50 p-4 border border-slate-200 rounded-xl space-y-3">
                <h4 className="font-bold text-slate-900 text-sm">
                  Credenciales de Conexión Supabase (Nube)
                </h4>
                <div className="space-y-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 mb-1">URL del Proyecto Supabase</label>
                    <input
                      type="text"
                      value={dbConfigUrl}
                      onChange={(e) => {
                        setDbConfigUrl(e.target.value);
                        setSaveSuccess(false);
                      }}
                      placeholder="https://your-project.supabase.co"
                      className="w-full text-xs font-mono bg-white border border-slate-200 rounded-lg px-3 py-2 outline-none focus:border-indigo-500 text-slate-800"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 mb-1">Anon Key / JWT de Supabase</label>
                    <input
                      type="password"
                      value={dbConfigKey}
                      onChange={(e) => {
                        setDbConfigKey(e.target.value);
                        setSaveSuccess(false);
                      }}
                      placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
                      className="w-full text-xs font-mono bg-white border border-slate-200 rounded-lg px-3 py-2 outline-none focus:border-indigo-500 text-slate-800"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] text-slate-400">
                    {supabaseService.getCredentials().isEnvConfigured 
                      ? '✔️ Cargadas desde variables de entorno.' 
                      : '✏️ Configuración manual guardada localmente.'}
                  </span>
                  <button
                    onClick={handleDbSaveAndConnect}
                    className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs px-4 py-2 rounded-lg transition-colors shadow-sm"
                  >
                    Guardar y Conectar
                  </button>
                </div>
                {saveSuccess && (
                   <p className="text-xs text-emerald-600 font-semibold mt-1">¡Credenciales aplicadas correctamente! Intentando conectar...</p>
                )}
              </div>

              <p>
                Para que los cambios de tu inventario, ventas y tasa de cambio se guarden de forma automática y duradera, debes crear las siguientes tres tablas en tu base de datos de Supabase:
              </p>
              <div className="bg-slate-50 p-4 border border-slate-200 rounded-xl space-y-2">
                <div className="flex justify-between items-center">
                  <span className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                    <span className="bg-violet-100 text-violet-700 w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold">SQL</span> 
                    Script de Creación de Tablas
                  </span>
                  <button 
                    onClick={() => copyToClipboard(`CREATE TABLE config (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE products (
  id TEXT PRIMARY KEY,
  name TEXT,
  category TEXT,
  price NUMERIC,
  currency TEXT,
  unit TEXT,
  units_per_case NUMERIC DEFAULT 1,
  stock NUMERIC,
  barcode TEXT,
  cost NUMERIC DEFAULT 0,
  profit_margin NUMERIC DEFAULT 0
);

CREATE TABLE sales (
  id TEXT PRIMARY KEY,
  timestamp BIGINT,
  items JSONB,
  total_usd NUMERIC,
  total_bsf NUMERIC,
  rate_at_sale NUMERIC,
  payment_method TEXT,
  customer_name TEXT,
  payment_reference TEXT
);

INSERT INTO config (key, value) VALUES ('exchangeRate', '36.5') ON CONFLICT (key) DO NOTHING;

-- Desactivar Row Level Security (RLS) para permitir lectura/escritura pública directa:
ALTER TABLE config DISABLE ROW LEVEL SECURITY;
ALTER TABLE products DISABLE ROW LEVEL SECURITY;
ALTER TABLE sales DISABLE ROW LEVEL SECURITY;

-- OPTATIVO: O si prefieres mantener RLS activado pero dar acceso libre al rol 'anon' de Supabase:
-- DROP POLICY IF EXISTS "Permitir todo a anon en config" ON config;
-- CREATE POLICY "Permitir todo a anon en config" ON config FOR ALL TO anon USING (true) WITH CHECK (true);
-- DROP POLICY IF EXISTS "Permitir todo a anon en products" ON products;
-- CREATE POLICY "Permitir todo a anon en products" ON products FOR ALL TO anon USING (true) WITH CHECK (true);
-- DROP POLICY IF EXISTS "Permitir todo a anon en sales" ON sales;
-- CREATE POLICY "Permitir todo a anon en sales" ON sales FOR ALL TO anon USING (true) WITH CHECK (true);`)}
                    className="flex items-center gap-1 text-[11px] font-bold text-violet-600 hover:text-violet-700 hover:bg-violet-50 border border-violet-200 rounded px-2 py-1 transition-colors"
                  >
                    <Copy className="w-3.5 h-3.5" /> Copiar SQL Completo
                  </button>
                </div>
                <p className="text-xs text-slate-500">Haz clic en el botón superior, luego ve al menú <strong>SQL Editor</strong> de tu panel de Supabase, crea una consulta (New Query), pega el código y presiona <strong>Run</strong>.</p>
                <pre className="bg-slate-900 text-slate-100 px-3 py-2 border border-slate-800 rounded font-mono text-[10px] overflow-x-auto max-h-[160px] leading-relaxed">
{`CREATE TABLE config (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE products (
  id TEXT PRIMARY KEY,
  name TEXT,
  category TEXT,
  price NUMERIC,
  currency TEXT,
  unit TEXT,
  units_per_case NUMERIC DEFAULT 1,
  stock NUMERIC,
  barcode TEXT,
  cost NUMERIC DEFAULT 0,
  profit_margin NUMERIC DEFAULT 0
);

CREATE TABLE sales (
  id TEXT PRIMARY KEY,
  timestamp BIGINT,
  items JSONB,
  total_usd NUMERIC,
  total_bsf NUMERIC,
  rate_at_sale NUMERIC,
  payment_method TEXT,
  customer_name TEXT,
  payment_reference TEXT
);

INSERT INTO config (key, value) VALUES ('exchangeRate', '36.5') ON CONFLICT (key) DO NOTHING;

-- Desactivar Row Level Security (RLS) para permitir lectura/escritura pública directa:
ALTER TABLE config DISABLE ROW LEVEL SECURITY;
ALTER TABLE products DISABLE ROW LEVEL SECURITY;
ALTER TABLE sales DISABLE ROW LEVEL SECURITY;`}
                </pre>
              </div>
              <div className="bg-violet-50 border border-violet-200 p-4 rounded-xl text-xs text-violet-800 space-y-1 bg-opacity-70">
                <h5 className="font-bold">💡 Instrucción Rápida Supabase:</h5>
                <ol className="list-decimal pl-4 space-y-1">
                  <li>Pega el código SQL en el panel SQL Editor de Supabase y ejecútalo.</li>
                  <li>Vuelve aquí y presiona <strong className="text-violet-950 text-xs">Verificar Conexión de Datos</strong>.</li>
                </ol>
              </div>
            </div>

            {/* Acciones del Modal */}
            <div className="mt-6 pt-3 border-t border-slate-100 flex gap-3 font-sans">
              <button 
                onClick={() => {
                  syncWithDatabase();
                  setShowSyncModal(false);
                }}
                className="flex-1 bg-blue-600 hover:bg-blue-700 text-white px-4 py-3 rounded-xl font-bold transition-colors shadow-sm text-sm"
              >
                Verificar Conexión de Datos
              </button>
              <button 
                onClick={() => setShowSyncModal(false)}
                className="bg-slate-100 hover:bg-slate-200 text-slate-700 px-4 py-3 rounded-xl font-bold transition-colors text-sm"
              >
                Continuar en Modo Local
              </button>
            </div>

          </div>
        </div>
      )}
    </div>
  );
};

export default App;
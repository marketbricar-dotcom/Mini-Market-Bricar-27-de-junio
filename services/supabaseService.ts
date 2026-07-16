import { createClient } from '@supabase/supabase-js';
import { Product, Sale, Currency, ProductCategory, PaymentMethod } from '../types';

// Read from environment variables or localStorage
let supabaseUrl = import.meta.env.VITE_SUPABASE_URL || localStorage.getItem('venstore_supabase_url') || '';
let supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || localStorage.getItem('venstore_supabase_anon_key') || '';

// Initialize client
export let supabase = supabaseUrl && supabaseAnonKey 
  ? createClient(supabaseUrl, supabaseAnonKey) 
  : null;

export let rlsErrorListener: ((tableName: string, errorMsg: string) => void) | null = null;

export const supabaseService = {
  setRlsErrorListener(listener: (tableName: string, errorMsg: string) => void) {
    rlsErrorListener = listener;
  },

  isEnabled(): boolean {
    return !!supabase;
  },

  updateCredentials(url: string, anonKey: string) {
    if (url && anonKey) {
      localStorage.setItem('venstore_supabase_url', url);
      localStorage.setItem('venstore_supabase_anon_key', anonKey);
      supabaseUrl = url;
      supabaseAnonKey = anonKey;
      supabase = createClient(url, anonKey);
    } else {
      localStorage.removeItem('venstore_supabase_url');
      localStorage.removeItem('venstore_supabase_anon_key');
      supabaseUrl = '';
      supabaseAnonKey = '';
      supabase = null;
    }
  },

  getCredentials() {
    return {
      url: supabaseUrl,
      anonKey: supabaseAnonKey,
      isEnvConfigured: !!(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY)
    };
  },

  /**
   * Check connection by querying the config table.
   */
  async checkConnection(): Promise<{ success: boolean; missingTables: string[]; error?: string; isOffline?: boolean }> {
    if (!supabase) {
      return {
        success: false,
        missingTables: ['config', 'products', 'sales'],
        error: 'Las variables de entorno VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY no están configuradas.'
      };
    }

    const missing: string[] = [];
    let networkError = false;
    let errorMsg = '';
    
    const isNetworkError = (msg: string) => {
      const lower = msg.toLowerCase();
      return lower.includes('fetch') || lower.includes('network') || lower.includes('cors') || lower.includes('failed to fetch') || lower.includes('load failed') || lower.includes('timeout') || lower.includes('failed to connect');
    };

    try {
      // 1. Test config
      const { error: confError } = await supabase.from('config').select('key').limit(1);
      if (confError) {
        console.warn('Error reading config table:', confError.message);
        if (isNetworkError(confError.message)) {
          networkError = true;
          errorMsg = confError.message;
        } else {
          missing.push('config');
        }
      }

      // 2. Test products
      const { error: prodError } = await supabase.from('products').select('id').limit(1);
      if (prodError) {
        console.warn('Error reading products table:', prodError.message);
        if (isNetworkError(prodError.message)) {
          networkError = true;
          errorMsg = prodError.message;
        } else {
          missing.push('products');
        }
      }

      // 3. Test sales
      const { error: salesError } = await supabase.from('sales').select('id').limit(1);
      if (salesError) {
        console.warn('Error reading sales table:', salesError.message);
        if (isNetworkError(salesError.message)) {
          networkError = true;
          errorMsg = salesError.message;
        } else {
          missing.push('sales');
        }
      }

      if (networkError) {
        return {
          success: false,
          missingTables: [],
          isOffline: true,
          error: 'No se pudo conectar a Supabase por un error de red. ¿Tiene conexión a internet?'
        };
      }

      return {
        success: missing.length === 0,
        missingTables: missing,
        error: missing.length > 0 ? `Tablas faltantes en Supabase: ${missing.join(', ')}. Recuerda crear las tablas correspondientes.` : undefined
      };
    } catch (e: any) {
      const msg = e?.message || '';
      const offline = isNetworkError(msg);
      return {
        success: false,
        missingTables: offline ? [] : ['config', 'products', 'sales'],
        isOffline: offline,
        error: offline ? 'Sin conexión a internet / Supabase inaccesible.' : (msg || 'Error al conectar con Supabase.')
      };
    }
  },

  /**
   * Fetches exchange rate from Supabase 'config' table.
   */
  async fetchExchangeRate(fallbackRate: number): Promise<number> {
    if (!supabase) return fallbackRate;
    try {
      const { data, error } = await supabase
        .from('config')
        .select('value')
        .eq('key', 'exchangeRate')
        .maybeSingle();

      if (error) {
        console.error('Error fetching exchange rate from Supabase:', error.message);
        return fallbackRate;
      }

      if (data && data.value) {
        const parsed = parseFloat(data.value);
        return isNaN(parsed) ? fallbackRate : parsed;
      }

      // If key doesn't exist, try to save it
      await this.saveExchangeRate(fallbackRate);
      return fallbackRate;
    } catch (e) {
      console.error('Exception fetching exchange rate:', e);
      return fallbackRate;
    }
  },

  /**
   * Saves/Updates exchange rate in Supabase 'config' table.
   */
  async saveExchangeRate(rate: number): Promise<boolean> {
    if (!supabase) return false;
    try {
      const payload = { key: 'exchangeRate', value: rate.toString() };

      const { data: existing, error: checkError } = await supabase
        .from('config')
        .select('key')
        .eq('key', 'exchangeRate')
        .maybeSingle();

      if (checkError) {
        console.warn('Error checking exchange rate, falling back to upsert:', checkError.message);
        const { error } = await supabase
          .from('config')
          .upsert(payload, { onConflict: 'key' });
        
        if (error) {
          console.error('Error saving exchange rate to Supabase:', error.message);
          if (error.message.toLowerCase().includes('row-level security') || error.message.toLowerCase().includes('rls') || error.message.toLowerCase().includes('policy')) {
            rlsErrorListener?.('config', error.message);
          }
          return false;
        }
      } else if (existing) {
        const { error: updateError } = await supabase
          .from('config')
          .update(payload)
          .eq('key', 'exchangeRate');

        if (updateError) {
          console.error('Error updating exchange rate in Supabase:', updateError.message);
          if (updateError.message.toLowerCase().includes('row-level security') || updateError.message.toLowerCase().includes('rls') || updateError.message.toLowerCase().includes('policy')) {
            rlsErrorListener?.('config', updateError.message);
          }
          return false;
        }
      } else {
        const { error: insertError } = await supabase
          .from('config')
          .insert(payload);

        if (insertError) {
          console.error('Error inserting exchange rate in Supabase:', insertError.message);
          if (insertError.message.toLowerCase().includes('row-level security') || insertError.message.toLowerCase().includes('rls') || insertError.message.toLowerCase().includes('policy')) {
            rlsErrorListener?.('config', insertError.message);
          }
          return false;
        }
      }
      return true;
    } catch (e: any) {
      console.error('Exception saving exchange rate:', e);
      const msg = e?.message || '';
      if (msg.toLowerCase().includes('row-level security') || msg.toLowerCase().includes('rls') || msg.toLowerCase().includes('policy')) {
        rlsErrorListener?.('config', msg);
      }
      return false;
    }
  },

  /**
   * Fetches critical stock threshold from Supabase 'config' table.
   */
  async fetchCriticalThreshold(fallback: number): Promise<number> {
    if (!supabase) return fallback;
    try {
      const { data, error } = await supabase
        .from('config')
        .select('value')
        .eq('key', 'criticalThreshold')
        .maybeSingle();

      if (error) {
        console.error('Error fetching critical stock threshold from Supabase:', error.message);
        return fallback;
      }

      if (data && data.value) {
        const parsed = parseInt(data.value, 10);
        return isNaN(parsed) ? fallback : parsed;
      }

      // If key doesn't exist, try to save it
      await this.saveCriticalThreshold(fallback);
      return fallback;
    } catch (e) {
      console.error('Exception fetching criticalThreshold:', e);
      return fallback;
    }
  },

  /**
   * Saves/Updates critical stock threshold in Supabase 'config' table.
   */
  async saveCriticalThreshold(threshold: number): Promise<boolean> {
    if (!supabase) return false;
    try {
      const payload = { key: 'criticalThreshold', value: threshold.toString() };

      const { data: existing, error: checkError } = await supabase
        .from('config')
        .select('key')
        .eq('key', 'criticalThreshold')
        .maybeSingle();

      if (checkError) {
        console.warn('Error checking criticalThreshold, falling back to upsert:', checkError.message);
        const { error } = await supabase
          .from('config')
          .upsert(payload, { onConflict: 'key' });

        if (error) {
          console.error('Error saving criticalThreshold to Supabase:', error.message);
          if (error.message.toLowerCase().includes('row-level security') || error.message.toLowerCase().includes('rls') || error.message.toLowerCase().includes('policy')) {
            rlsErrorListener?.('config', error.message);
          }
          return false;
        }
      } else if (existing) {
        const { error: updateError } = await supabase
          .from('config')
          .update(payload)
          .eq('key', 'criticalThreshold');

        if (updateError) {
          console.error('Error updating criticalThreshold in Supabase:', updateError.message);
          if (updateError.message.toLowerCase().includes('row-level security') || updateError.message.toLowerCase().includes('rls') || updateError.message.toLowerCase().includes('policy')) {
            rlsErrorListener?.('config', updateError.message);
          }
          return false;
        }
      } else {
        const { error: insertError } = await supabase
          .from('config')
          .insert(payload);

        if (insertError) {
          console.error('Error inserting criticalThreshold in Supabase:', insertError.message);
          if (insertError.message.toLowerCase().includes('row-level security') || insertError.message.toLowerCase().includes('rls') || insertError.message.toLowerCase().includes('policy')) {
            rlsErrorListener?.('config', insertError.message);
          }
          return false;
        }
      }
      return true;
    } catch (e: any) {
      console.error('Exception saving criticalThreshold:', e);
      const msg = e?.message || '';
      if (msg.toLowerCase().includes('row-level security') || msg.toLowerCase().includes('rls') || msg.toLowerCase().includes('policy')) {
        rlsErrorListener?.('config', msg);
      }
      return false;
    }
  },

  /**
   * Fetches all products from 'products' table.
   */
  async fetchInventory(): Promise<Product[]> {
    if (!supabase) return [];
    try {
      const { data, error } = await supabase
        .from('products')
        .select('*')
        .order('name', { ascending: true });

      if (error) {
        console.error('Error fetching inventory from Supabase:', error.message);
        throw error;
      }

      if (!data) return [];

      return data.map((item: any) => ({
        id: item.id || crypto.randomUUID(),
        name: item.name || '',
        category: (item.category as ProductCategory) || ProductCategory.OTROS,
        price: Number(item.price) || 0,
        currency: (item.currency as Currency) || Currency.USD,
        unit: item.unit || 'Unidad',
        unitsPerCase: Number(item.units_per_case) || 1,
        stock: Number(item.stock) || 0,
        barcode: item.barcode || '',
        cost: Number(item.cost) || 0,
        profitMargin: Number(item.profit_margin) || 0
      }));
    } catch (e) {
      console.error('Exception fetching inventory:', e);
      throw e;
    }
  },

  /**
   * Saves (adds or updates) a product.
   */
  async saveProduct(product: Product, _isNew: boolean): Promise<boolean> {
    if (!supabase) return false;
    try {
      const payload = {
        id: product.id,
        name: product.name,
        category: product.category,
        price: product.price,
        currency: product.currency,
        unit: product.unit,
        units_per_case: product.unitsPerCase || 1,
        stock: product.stock,
        barcode: product.barcode || '',
        cost: product.cost || 0,
        profit_margin: product.profitMargin || 0
      };

      // Check if product exists to determine INSERT vs UPDATE
      const { data: existing, error: checkError } = await supabase
        .from('products')
        .select('id')
        .eq('id', product.id)
        .maybeSingle();

      if (checkError) {
        console.warn('Error checking product existence, falling back to upsert:', checkError.message);
        const { error: prodError } = await supabase
          .from('products')
          .upsert(payload, { onConflict: 'id' });
        
        if (prodError) {
          console.error('Error upserting product to Supabase:', prodError.message);
          if (prodError.message.toLowerCase().includes('row-level security') || prodError.message.toLowerCase().includes('rls') || prodError.message.toLowerCase().includes('policy')) {
            rlsErrorListener?.('products', prodError.message);
          }
          return false;
        }
      } else if (existing) {
        // Exists, perform update
        const { error: updateError } = await supabase
          .from('products')
          .update(payload)
          .eq('id', product.id);

        if (updateError) {
          console.error('Error updating product in Supabase:', updateError.message);
          if (updateError.message.toLowerCase().includes('row-level security') || updateError.message.toLowerCase().includes('rls') || updateError.message.toLowerCase().includes('policy')) {
            rlsErrorListener?.('products', updateError.message);
          }
          return false;
        }
      } else {
        // Does not exist, perform insert
        const { error: insertError } = await supabase
          .from('products')
          .insert(payload);

        if (insertError) {
          console.error('Error inserting product in Supabase:', insertError.message);
          if (insertError.message.toLowerCase().includes('row-level security') || insertError.message.toLowerCase().includes('rls') || insertError.message.toLowerCase().includes('policy')) {
            rlsErrorListener?.('products', insertError.message);
          }
          return false;
        }
      }
      return true;
    } catch (e: any) {
      console.error('Exception saving product:', e);
      const msg = e?.message || '';
      if (msg.toLowerCase().includes('row-level security') || msg.toLowerCase().includes('rls') || msg.toLowerCase().includes('policy')) {
        rlsErrorListener?.('products', msg);
      }
      return false;
    }
  },

  /**
   * Deletes a product from 'products' table.
   */
  async deleteProduct(productId: string): Promise<boolean> {
    if (!supabase) return false;
    try {
      const { error } = await supabase
        .from('products')
        .delete()
        .eq('id', productId);

      if (error) {
        console.error('Error deleting product from Supabase:', error.message);
        return false;
      }
      return true;
    } catch (e) {
      console.error('Exception deleting product:', e);
      return false;
    }
  },

  /**
   * Fetches sales from 'sales' table.
   * Automatically clears records older than 1 year to comply with data retention policy.
   */
  async fetchSales(): Promise<Sale[]> {
    if (!supabase) return [];
    try {
      const oneYearAgo = Date.now() - 365 * 24 * 60 * 60 * 1000;
      
      // Auto-prune old sales on load to guarantee 1-year retention limit
      try {
        await supabase
          .from('sales')
          .delete()
          .lt('timestamp', oneYearAgo);
      } catch (e) {
        console.warn('Silent warning pruning old sales on load:', e);
      }

      const { data, error } = await supabase
        .from('sales')
        .select('*')
        .order('timestamp', { ascending: true });

      if (error) {
        console.error('Error fetching sales from Supabase:', error.message);
        throw error;
      }

      if (!data) return [];

      return data.map((item: any) => {
        let parsedItems = [];
        try {
          parsedItems = typeof item.items === 'string' 
            ? JSON.parse(item.items) 
            : (Array.isArray(item.items) ? item.items : []);
        } catch (e) {
          console.error('Error parsing sale items:', e);
        }

        return {
          id: item.id || crypto.randomUUID(),
          timestamp: Number(item.timestamp) || Date.now(),
          items: parsedItems,
          totalUSD: Number(item.total_usd) || 0,
          totalBsF: Number(item.total_bsf) || 0,
          rateAtSale: Number(item.rate_at_sale) || 36.5,
          paymentMethod: (item.payment_method as PaymentMethod) || PaymentMethod.EFECTIVO_USD,
          customerName: item.customer_name || undefined,
          paymentReference: item.payment_reference || undefined
        };
      });
    } catch (e) {
      console.error('Exception fetching sales:', e);
      throw e;
    }
  },

  /**
   * Saves a sale (appends to 'sales' table) and updates stocks in 'products' table.
   */
  async saveSale(sale: Sale, updatedInventory: Product[]): Promise<boolean> {
    if (!supabase) return false;
    try {
      const payload = {
        id: sale.id,
        timestamp: sale.timestamp,
        items: typeof sale.items === 'string' ? sale.items : JSON.stringify(sale.items), // Stringify items to support both text and jsonb postgres columns
        total_usd: sale.totalUSD,
        total_bsf: sale.totalBsF,
        rate_at_sale: sale.rateAtSale,
        payment_method: sale.paymentMethod,
        customer_name: sale.customerName || '',
        payment_reference: sale.paymentReference || ''
      };

      // Check if sale exists to determine INSERT vs UPDATE
      const { data: existing, error: checkError } = await supabase
        .from('sales')
        .select('id')
        .eq('id', sale.id)
        .maybeSingle();

      if (checkError) {
        console.warn('Error checking sale existence, falling back to upsert:', checkError.message);
        const { error: saleError } = await supabase
          .from('sales')
          .upsert(payload, { onConflict: 'id' });

        if (saleError) {
          console.error('Failed to upsert sale row in Supabase:', saleError.message);
          if (saleError.message.toLowerCase().includes('row-level security') || saleError.message.toLowerCase().includes('rls') || saleError.message.toLowerCase().includes('policy')) {
            rlsErrorListener?.('sales', saleError.message);
          }
          return false;
        }
      } else if (existing) {
        // Perform UPDATE
        const { error: updateError } = await supabase
          .from('sales')
          .update(payload)
          .eq('id', sale.id);

        if (updateError) {
          console.error('Failed to update sale row in Supabase:', updateError.message);
          if (updateError.message.toLowerCase().includes('row-level security') || updateError.message.toLowerCase().includes('rls') || updateError.message.toLowerCase().includes('policy')) {
            rlsErrorListener?.('sales', updateError.message);
          }
          return false;
        }
      } else {
        // Perform INSERT
        const { error: insertError } = await supabase
          .from('sales')
          .insert(payload);

        if (insertError) {
          console.error('Failed to insert sale row in Supabase:', insertError.message);
          if (insertError.message.toLowerCase().includes('row-level security') || insertError.message.toLowerCase().includes('rls') || insertError.message.toLowerCase().includes('policy')) {
            rlsErrorListener?.('sales', insertError.message);
          }
          return false;
        }
      }

      // 2. Update stock value for each item in the product list
      for (const item of sale.items) {
        if (!item.isManual && item.productId) {
          const matchingProduct = updatedInventory.find(p => p.id === item.productId);
          if (matchingProduct) {
            const { error: stockError } = await supabase
              .from('products')
              .update({ stock: matchingProduct.stock })
              .eq('id', item.productId);
              
            if (stockError && (stockError.message.toLowerCase().includes('row-level security') || stockError.message.toLowerCase().includes('rls') || stockError.message.toLowerCase().includes('policy'))) {
              rlsErrorListener?.('products', stockError.message);
            }
          }
        }
      }

      return true;
    } catch (e: any) {
      console.error('Exception registering sale / stock changes in Supabase:', e);
      const msg = e?.message || '';
      if (msg.toLowerCase().includes('row-level security') || msg.toLowerCase().includes('rls') || msg.toLowerCase().includes('policy')) {
        rlsErrorListener?.('sales', msg);
      }
      return false;
    }
  },

  /**
   * Explicitly prunes database sales older than 1 year (365 days).
   */
  async pruneOldSales(): Promise<{ success: boolean, countDeleted?: number, error?: string }> {
    if (!supabase) return { success: false, error: 'Supabase no conectado' };
    try {
      const oneYearAgo = Date.now() - 365 * 24 * 60 * 60 * 1000;
      
      // Get count first (just to verify deletions)
      const { data, error } = await supabase
        .from('sales')
        .delete()
        .lt('timestamp', oneYearAgo)
        .select('id');

      if (error) {
        throw error;
      }

      return {
        success: true,
        countDeleted: data ? data.length : 0
      };
    } catch (e: any) {
      console.error('Exception pruning sales:', e);
      return {
        success: false,
        error: e.message || 'Error al depurar ventas viejas'
      };
    }
  },

  /**
   * Deletes a sale from the 'sales' table.
   */
  async deleteSale(saleId: string): Promise<boolean> {
    if (!supabase) return false;
    try {
      const { error } = await supabase
        .from('sales')
        .delete()
        .eq('id', saleId);

      if (error) {
        console.error('Error deleting sale from Supabase:', error.message);
        return false;
      }
      return true;
    } catch (e) {
      console.error('Exception deleting sale:', e);
      return false;
    }
  },

  /**
   * Updates an existing sale in 'sales' table.
   */
  async updateSale(sale: Sale): Promise<boolean> {
    if (!supabase) return false;
    try {
      const payload = {
        timestamp: sale.timestamp,
        items: JSON.stringify(sale.items), // Stringify items to support both text and jsonb columns
        total_usd: sale.totalUSD,
        total_bsf: sale.totalBsF,
        rate_at_sale: sale.rateAtSale,
        payment_method: sale.paymentMethod,
        customer_name: sale.customerName || '',
        payment_reference: sale.paymentReference || ''
      };

      const { error } = await supabase
        .from('sales')
        .update(payload)
        .eq('id', sale.id);

      if (error) {
        console.error('Error updating sale in Supabase:', error.message);
        return false;
      }
      return true;
    } catch (e) {
      console.error('Exception updating sale:', e);
      return false;
    }
  },

  /**
   * Gracefully updates any status on a 'credits' table if it exists in Supabase.
   */
  async updateCreditStatus(customerName: string, status: string): Promise<boolean> {
    if (!supabase) return false;
    try {
      const { error } = await supabase
        .from('credits')
        .update({ status: status })
        .eq('customer_name', customerName);

      if (error) {
        console.warn('Silent notice: credits table might not exist or lacks matching rows:', error.message);
        return false;
      }
      return true;
    } catch (e) {
      console.warn('Silent notice: Exception updating credits table:', e);
      return false;
    }
  }
};

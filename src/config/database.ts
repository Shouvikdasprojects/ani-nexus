import mongoose, { Connection, Model } from 'mongoose';
import { config } from './index.js';
import { FranchiseSchema, IFranchise, Franchise } from '../models/Franchise.js';
import { CharacterSchema, ICharacter, Character } from '../models/Character.js';
import { StaffSchema, IStaff, Staff } from '../models/Staff.js';
import { NewsSchema, INews, News } from '../models/News.js';
import { ScheduleSnapshotSchema, IScheduleSnapshot, ScheduleSnapshot } from '../models/ScheduleSnapshot.js';
import { MangaSchema, IManga, Manga } from '../models/Manga.js';

// Connection Handles
let overflowConnection: Connection | null = null;
let vault1bConnection: Connection | null = null;
let vault1cConnection: Connection | null = null;
let vault2bConnection: Connection | null = null;
let realtimeConnection: Connection | null = null;

// Vault 1B: Primary Overflow Models (Anime, Characters, Staff)
let Vault1BFranchise: Model<IFranchise> | null = null;
let Vault1BCharacter: Model<ICharacter> | null = null;
let Vault1BStaff: Model<IStaff> | null = null;
let Vault1CFranchise: Model<IFranchise> | null = null;
let Vault1CCharacter: Model<ICharacter> | null = null;
let Vault1CStaff: Model<IStaff> | null = null;

// Vault 2: Reading Archive Models (Manga, Manhwa, Novels)
let OverflowFranchise: Model<IFranchise> | null = null;
let OverflowCharacter: Model<ICharacter> | null = null;
let OverflowStaff: Model<IStaff> | null = null;
let OverflowManga: Model<IManga> | null = null;

// Vault 2B: Reading Overflow Models
let Vault2BManga: Model<IManga> | null = null;

// Vault 3: Real-Time Models (News & Schedule ONLY)
let RealtimeNews: Model<INews> | null = null;
let RealtimeSchedule: Model<IScheduleSnapshot> | null = null;

// Storage Capacity Monitor for Vaults (Atlas M0 calculates Data Size + Index Size against 512MB)
let isPrimaryFull = false;
let lastStorageCheck = 0;
const STORAGE_CHECK_INTERVAL = 60 * 1000; // 1 minute interval for responsive rolling
const PRIMARY_CAPACITY_LIMIT_MB = 450; // 450MB threshold (62MB safety cushion below 512MB limit)

export function getCapacityLimitMB(): number {
  return PRIMARY_CAPACITY_LIMIT_MB;
}

export async function getVaultLogicalMB(conn: Connection | null | undefined): Promise<number> {
  try {
    if (!conn?.db) return 0;
    const stats = await conn.db.stats();
    if (!stats) return 0;
    return ((stats.dataSize || 0) + (stats.indexSize || 0)) / (1024 * 1024);
  } catch {
    return 0;
  }
}

export async function isPrimaryVaultFull(): Promise<boolean> {
  const now = Date.now();
  if (now - lastStorageCheck < STORAGE_CHECK_INTERVAL) {
    return isPrimaryFull;
  }

  try {
    const stats = await mongoose.connection.db?.stats();
    if (stats) {
      // Atlas M0 Free Tier calculates capacity as Logical Data Size + Index Size
      const sizeMB = ((stats.dataSize || 0) + (stats.indexSize || 0)) / (1024 * 1024);
      isPrimaryFull = sizeMB >= PRIMARY_CAPACITY_LIMIT_MB;
      lastStorageCheck = now;
      console.log(`📊 [Storage Monitor] Vault 1 (Primary): ${sizeMB.toFixed(2)} MB / 512 MB (Capacity Full: ${isPrimaryFull})`);
    }
  } catch (err: any) {
    console.warn('⚠️ [Storage Check Warning]:', err.message);
  }

  return isPrimaryFull;
}

export async function connectDatabase(): Promise<typeof mongoose> {
  const primaryUri = config.mongodb.primaryUri || config.mongodb.uri;
  if (!primaryUri) {
    throw new Error('MONGODB_PRIMARY_URI or MONGODB_URI is not set in configuration.');
  }

  // 1. Connect Vault 1: Primary Core Media Archive (aninexusapidb2)
  mongoose.connection.on('connected', () => {
    console.log('🏛️  [Vault 1: Primary Media Archive] Connected: aninexusapidb2 (Core Catalog: 634+ Franchises, Characters, Staff)');
  });

  mongoose.connection.on('error', (err) => {
    console.error('⚠️ [Vault 1 Error]:', err.message);
  });

  const primaryConn = await mongoose.connect(primaryUri, {
    maxPoolSize: 10,
    minPoolSize: 2,
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 45000,
    family: 4,
  });

  // Initial Storage Check
  isPrimaryVaultFull().catch(() => {});

  // 1B. Connect Vault 1B: Primary Overflow Hub (Anime, Characters & Staff)
  const vault1bUri = config.mongodb.vault1bUri;
  if (vault1bUri && vault1bUri !== primaryUri) {
    try {
      vault1bConnection = mongoose.createConnection(vault1bUri, {
        maxPoolSize: 10,
        minPoolSize: 0,
        serverSelectionTimeoutMS: 10000,
        socketTimeoutMS: 45000,
        family: 4,
      });

      vault1bConnection.on('connected', () => {
        console.log('🏛️  [Vault 1B: Primary Spillover Hub] Connected: cluster0.gxnhnnv (Anime, Character & Staff Overflow ready)');
      });

      vault1bConnection.on('error', (err) => {
        console.warn('⚠️ [Vault 1B Warning]:', err.message);
      });

      await vault1bConnection.asPromise();

      Vault1BFranchise = vault1bConnection.model<IFranchise>('Franchise', FranchiseSchema);
      Vault1BCharacter = vault1bConnection.model<ICharacter>('Character', CharacterSchema);
      Vault1BStaff = vault1bConnection.model<IStaff>('Staff', StaffSchema);
    } catch (err: any) {
      console.warn('⚠️ Could not initialize Vault 1B (Primary Overflow) connection:', err.message);
    }
  }

  // 1C. Connect Vault 1C (Secondary Overflow for Vault 1B)
  const vault1cUri = process.env.MONGODB_URI_VAULT_1C;
  if (vault1cUri && vault1cUri !== primaryUri && vault1cUri !== vault1bUri) {
    try {
      vault1cConnection = mongoose.createConnection(vault1cUri, {
        maxPoolSize: 10,
        minPoolSize: 0,
        family: 4,
        serverSelectionTimeoutMS: 10000,
        socketTimeoutMS: 45000,
      });
      await vault1cConnection.asPromise();
      Vault1CFranchise = vault1cConnection.model<IFranchise>('Franchise', FranchiseSchema);
      Vault1CCharacter = vault1cConnection.model<ICharacter>('Character', CharacterSchema);
      Vault1CStaff = vault1cConnection.model<IStaff>('Staff', StaffSchema);
      console.log('🏛️  [Vault 1C: Secondary Spillover Hub] Connected (Anime, Character & Staff Overflow ready)');
    } catch (err: any) {
      console.warn('⚠️ Could not initialize Vault 1C connection:', err.message);
    }
  }

  // 2. Connect Vault 2: Reading Media Archive (cluster0.mfrvpnh)
  const overflowUri = config.mongodb.overflowUri || config.mongodb.secondaryUri;
  if (overflowUri && overflowUri !== primaryUri) {
    try {
      overflowConnection = mongoose.createConnection(overflowUri, {
        maxPoolSize: 10,
        minPoolSize: 2,
        serverSelectionTimeoutMS: 10000,
        socketTimeoutMS: 45000,
        family: 4,
      });

      overflowConnection.on('connected', () => {
        console.log('🛡️  [Vault 2: Reading Media Archive] Connected: cluster0 (Manga, Manhwa & Light Novels)');
      });

      overflowConnection.on('error', (err) => {
        console.warn('⚠️ [Vault 2 Warning]:', err.message);
      });

      await overflowConnection.asPromise();

      OverflowFranchise = overflowConnection.model<IFranchise>('Franchise', FranchiseSchema);
      OverflowCharacter = overflowConnection.model<ICharacter>('Character', CharacterSchema);
      OverflowStaff = overflowConnection.model<IStaff>('Staff', StaffSchema);
      OverflowManga = overflowConnection.model<IManga>('Manga', MangaSchema);
    } catch (err: any) {
      console.warn('⚠️ Could not initialize Vault 2 (Overflow) connection:', err.message);
    }
  }

  // 2B. Connect Vault 2B: Reading Overflow Hub (Manga, Manhwa & Light Novels)
  const vault2bUri = config.mongodb.vault2bUri;
  if (vault2bUri) {
    try {
      vault2bConnection = mongoose.createConnection(vault2bUri, {
        maxPoolSize: 10,
        minPoolSize: 0,
        serverSelectionTimeoutMS: 10000,
        socketTimeoutMS: 45000,
        family: 4,
      });

      vault2bConnection.on('connected', () => {
        console.log('🛡️  [Vault 2B: Reading Spillover Hub] Connected: (Manga & Novels Overflow ready)');
      });

      vault2bConnection.on('error', (err) => {
        console.warn('⚠️ [Vault 2B Warning]:', err.message);
      });

      await vault2bConnection.asPromise();

      Vault2BManga = vault2bConnection.model<IManga>('Manga', MangaSchema);
    } catch (err: any) {
      console.warn('⚠️ Could not initialize Vault 2B (Reading Overflow) connection:', err.message);
    }
  }

  // 3. Connect Vault 3: Dedicated Real-Time & News/Schedule Hub (cluster0.nwa9aro)
  const realtimeUri = config.mongodb.realtimeUri;
  if (realtimeUri) {
    try {
      realtimeConnection = mongoose.createConnection(realtimeUri, {
        maxPoolSize: 10,
        minPoolSize: 2,
        serverSelectionTimeoutMS: 10000,
        socketTimeoutMS: 45000,
        family: 4,
      });

      realtimeConnection.on('connected', () => {
        console.log('⚡ [Vault 3: Real-Time & News/Schedule Hub] Connected: cluster0.nwa9aro (Dedicated 512MB RSS/TTL Hub)');
      });

      realtimeConnection.on('error', (err) => {
        console.warn('⚠️ [Vault 3 Warning]:', err.message);
      });

      await realtimeConnection.asPromise();

      RealtimeNews = realtimeConnection.model<INews>('News', NewsSchema);
      RealtimeSchedule = realtimeConnection.model<IScheduleSnapshot>('ScheduleSnapshot', ScheduleSnapshotSchema);
    } catch (err: any) {
      console.warn('⚠️ Could not initialize Vault 3 (Real-Time Hub) connection:', err.message);
    }
  }

  return primaryConn;
}

export function getSecondaryConnection(): Connection | null {
  return overflowConnection;
}

export function getVault1BConnection(): Connection | null {
  return vault1bConnection;
}

export function getVault1CConnection(): Connection | null {
  return vault1cConnection;
}

export function getVault2BConnection(): Connection | null {
  return vault2bConnection;
}

export function getRealtimeConnection(): Connection | null {
  return realtimeConnection;
}

export function getSecondaryFranchiseModel(): Model<IFranchise> | null {
  return OverflowFranchise;
}

export function getVault1BFranchiseModel(): Model<IFranchise> | null {
  return Vault1BFranchise;
}

export function getCharacterModel(): Model<ICharacter> {
  return Character;
}

export function getVault1BCharacterModel(): Model<ICharacter> | null {
  return Vault1BCharacter;
}

export function getStaffModel(): Model<IStaff> {
  return Staff;
}

export function getVault1BStaffModel(): Model<IStaff> | null {
  return Vault1BStaff;
}

export function getNewsModel(): Model<INews> {
  return RealtimeNews || News;
}

export function getScheduleSnapshotModel(): Model<IScheduleSnapshot> {
  return RealtimeSchedule || ScheduleSnapshot;
}

export function getMangaModel(): Model<IManga> {
  return OverflowManga || (Manga as Model<IManga>);
}

export function getVault2BMangaModel(): Model<IManga> | null {
  return Vault2BManga;
}

export function getAllFranchiseModels(): Model<IFranchise>[] {
  const models: Model<IFranchise>[] = [Franchise];
  if (Vault1BFranchise) models.push(Vault1BFranchise);
  if (Vault1CFranchise) models.push(Vault1CFranchise);
  if (OverflowFranchise) models.push(OverflowFranchise);
  return models;
}

export function getAllCharacterModels(): Model<ICharacter>[] {
  const models: Model<ICharacter>[] = [Character];
  if (Vault1BCharacter) models.push(Vault1BCharacter);
  if (Vault1CCharacter) models.push(Vault1CCharacter);
  return models;
}

export function getAllStaffModels(): Model<IStaff>[] {
  const models: Model<IStaff>[] = [Staff];
  if (Vault1BStaff) models.push(Vault1BStaff);
  if (Vault1CStaff) models.push(Vault1CStaff);
  return models;
}

export function getAllMangaModels(): Model<IManga>[] {
  const primary = OverflowManga || (Manga as Model<IManga>);
  const models: Model<IManga>[] = [primary];
  if (Vault2BManga) models.push(Vault2BManga);
  return models;
}

let isVault2FullFlag = false;
let lastVault2Check = 0;
export async function isVault2Full(): Promise<boolean> {
  const now = Date.now();
  if (now - lastVault2Check < STORAGE_CHECK_INTERVAL) {
    return isVault2FullFlag;
  }
  try {
    if (overflowConnection?.db) {
      const stats = await overflowConnection.db.stats();
      if (stats) {
        const sizeMB = ((stats.dataSize || 0) + (stats.indexSize || 0)) / (1024 * 1024);
        isVault2FullFlag = sizeMB >= PRIMARY_CAPACITY_LIMIT_MB;
        lastVault2Check = now;
        console.log(`📊 [Storage Monitor] Vault 2 (Reading): ${sizeMB.toFixed(2)} MB / 512 MB (Capacity Full: ${isVault2FullFlag})`);
      }
    }
  } catch (err: any) {
    console.warn('⚠️ [Vault 2 Storage Check Warning]:', err.message);
  }
  return isVault2FullFlag;
}

let isVault1BFullFlag = false;
let lastVault1BCheck = 0;
export async function isVault1BFull(): Promise<boolean> {
  const now = Date.now();
  if (now - lastVault1BCheck < STORAGE_CHECK_INTERVAL) {
    return isVault1BFullFlag;
  }
  const sizeMB = await getVaultLogicalMB(vault1bConnection);
  isVault1BFullFlag = sizeMB >= PRIMARY_CAPACITY_LIMIT_MB;
  lastVault1BCheck = now;
  return isVault1BFullFlag;
}

let isVault2BFullFlag = false;
let lastVault2BCheck = 0;
export async function isVault2BFull(): Promise<boolean> {
  const now = Date.now();
  if (now - lastVault2BCheck < STORAGE_CHECK_INTERVAL) {
    return isVault2BFullFlag;
  }
  const sizeMB = await getVaultLogicalMB(vault2bConnection);
  isVault2BFullFlag = sizeMB >= PRIMARY_CAPACITY_LIMIT_MB;
  lastVault2BCheck = now;
  return isVault2BFullFlag;
}

export async function getTargetMangaWriteModel(): Promise<Model<IManga>> {
  const isFull = await isVault2Full();
  if (isFull && Vault2BManga) {
    console.log(`⚠️ [Multi-Vault Routing] Vault 2 full (>=${PRIMARY_CAPACITY_LIMIT_MB}MB). Directing save to Vault 2B (Reading Spillover)!`);
    return Vault2BManga;
  }
  return OverflowManga || (Manga as Model<IManga>);
}

/**
 * Returns the target model to write new franchises to.
 * Automatically spills over to Vault 1B if Vault 1 is full!
 */
export async function getTargetFranchiseWriteModel(): Promise<Model<IFranchise>> {
  const isFull = await isPrimaryVaultFull();
  if (isFull) {
    if (Vault1CFranchise && (await isVault1BFull())) {
      console.log(`⚠️ [Multi-Vault Routing] Vault 1 & 1B full (>=${PRIMARY_CAPACITY_LIMIT_MB}MB). Directing save to Vault 1C (Spillover)!`);
      return Vault1CFranchise;
    }
    if (Vault1BFranchise) {
      console.log(`⚠️ [Multi-Vault Routing] Vault 1 full (>=${PRIMARY_CAPACITY_LIMIT_MB}MB). Directing save to Vault 1B (Spillover)!`);
      return Vault1BFranchise;
    }
  }
  return Franchise;
}

export async function getTargetCharacterWriteModel(): Promise<Model<ICharacter>> {
  const isFull = await isPrimaryVaultFull();
  if (isFull) {
    if (Vault1CCharacter && (await isVault1BFull())) return Vault1CCharacter;
    if (Vault1BCharacter) return Vault1BCharacter;
  }
  return Character;
}

export async function getTargetStaffWriteModel(): Promise<Model<IStaff>> {
  const isFull = await isPrimaryVaultFull();
  if (isFull) {
    if (Vault1CStaff && (await isVault1BFull())) return Vault1CStaff;
    if (Vault1BStaff) return Vault1BStaff;
  }
  return Staff;
}

/**
 * Returns real-time connectivity status across all database vaults.
 */
export function getVaultHealthStatus() {
  const readyStates = ['disconnected', 'connected', 'connecting', 'disconnecting'];
  return {
    vault1Primary: readyStates[mongoose.connection.readyState] || 'unknown',
    vault1bOverflow: vault1bConnection ? (readyStates[vault1bConnection.readyState] || 'unknown') : 'standby',
    vault1cOverflow: vault1cConnection ? (readyStates[vault1cConnection.readyState] || 'unknown') : 'standby',
    vault2Reading: overflowConnection ? (readyStates[overflowConnection.readyState] || 'unknown') : 'standby',
    vault2bOverflow: vault2bConnection ? (readyStates[vault2bConnection.readyState] || 'unknown') : 'standby',
    vault3Realtime: realtimeConnection ? (readyStates[realtimeConnection.readyState] || 'unknown') : 'standby',
  };
}

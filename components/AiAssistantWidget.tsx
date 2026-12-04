"use client";

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { auth, db } from '../lib/firebase';
import { doc, getDoc, setDoc } from 'firebase/firestore';

interface Message {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestamp: string;
}

const DEFAULT_QUICK_PROMPTS = [
  '📊 شكد طلعنه البارحه؟',
  '📈 شكد مبيعاتنا اليوم ونسبة الاستلام؟',
  '📦 يا مواد قربت تخلص من المخزن؟',
  '⚠️ كم طلب راجع عدنا؟'
];

const QUICK_PROMPTS_STORAGE_KEY = 'mansa_ai_quick_prompts';

const DEFAULT_WIDTH = 390;
const DEFAULT_HEIGHT = 550;
const MIN_WIDTH = 340;
const MIN_HEIGHT = 380;

export default function AiAssistantWidget() {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'welcome',
      sender: 'assistant',
      text: 'هلا بيك يا غالي! أنا المساعد الذكي لنظام منسى (Mansa AI) 🤖\nمربوط مباشرة بسيرفر الطلبات، المبيعات، والمخزن. تكدر تسألني عن أي شي ببالك وبأي وقت!',
      timestamp: new Date().toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' })
    }
  ]);
  const [inputText, setInputText] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Customizable Quick Prompts state
  const [quickPrompts, setQuickPrompts] = useState<string[]>(DEFAULT_QUICK_PROMPTS);
  const [isEditingPrompts, setIsEditingPrompts] = useState(false);
  const [newPromptText, setNewPromptText] = useState('');

  // Load saved quick prompts from localStorage & Firestore
  useEffect(() => {
    try {
      const saved = localStorage.getItem(QUICK_PROMPTS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setQuickPrompts(parsed.filter((p: any) => typeof p === 'string' && p.trim()));
        }
      }
    } catch (e) {
      console.warn('Quick prompts localStorage error:', e);
    }

    const uid = auth.currentUser?.uid;
    if (uid) {
      getDoc(doc(db, 'users', uid, 'settings', 'ai_quick_prompts'))
        .then(snap => {
          if (snap.exists()) {
            const data = snap.data();
            if (Array.isArray(data?.prompts) && data.prompts.length > 0) {
              setQuickPrompts(data.prompts);
              try {
                localStorage.setItem(QUICK_PROMPTS_STORAGE_KEY, JSON.stringify(data.prompts));
              } catch {}
            }
          }
        })
        .catch(() => {});
    }
  }, [isOpen]);

  const persistPrompts = useCallback((updated: string[]) => {
    setQuickPrompts(updated);
    try {
      localStorage.setItem(QUICK_PROMPTS_STORAGE_KEY, JSON.stringify(updated));
    } catch (e) {
      console.warn('Failed to save quick prompts locally:', e);
    }
    const uid = auth.currentUser?.uid;
    if (uid) {
      setDoc(doc(db, 'users', uid, 'settings', 'ai_quick_prompts'), { prompts: updated }, { merge: true }).catch(() => {});
    }
  }, []);

  const handleUpdatePrompt = (index: number, value: string) => {
    const next = [...quickPrompts];
    next[index] = value;
    persistPrompts(next);
  };

  const handleDeletePrompt = (index: number) => {
    const next = quickPrompts.filter((_, i) => i !== index);
    persistPrompts(next);
  };

  const handleAddPrompt = () => {
    const trimmed = newPromptText.trim();
    if (!trimmed) return;
    persistPrompts([...quickPrompts, trimmed]);
    setNewPromptText('');
  };

  const handleResetPrompts = () => {
    persistPrompts(DEFAULT_QUICK_PROMPTS);
  };

  // Resizing state
  const [size, setSize] = useState<{ width: number; height: number }>({
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT
  });
  const [isResizing, setIsResizing] = useState(false);

  const resizeDataRef = useRef<{
    active: boolean;
    direction: 'top' | 'right' | 'top-right' | null;
    startX: number;
    startY: number;
    startWidth: number;
    startHeight: number;
  }>({
    active: false,
    direction: null,
    startX: 0,
    startY: 0,
    startWidth: DEFAULT_WIDTH,
    startHeight: DEFAULT_HEIGHT
  });

  // Load saved dimensions from localStorage on mount
  useEffect(() => {
    try {
      const savedW = localStorage.getItem('mansa_ai_chat_width');
      const savedH = localStorage.getItem('mansa_ai_chat_height');
      if (savedW && savedH) {
        const parsedW = parseInt(savedW, 10);
        const parsedH = parseInt(savedH, 10);
        const maxW = Math.min(950, window.innerWidth - 40);
        const maxH = Math.min(900, window.innerHeight - 100);

        if (!isNaN(parsedW) && !isNaN(parsedH)) {
          setSize({
            width: Math.max(MIN_WIDTH, Math.min(maxW, parsedW)),
            height: Math.max(MIN_HEIGHT, Math.min(maxH, parsedH))
          });
        }
      }
    } catch (e) {
      console.warn('LocalStorage error:', e);
    }
  }, []);

  // Auto-scroll messages
  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isOpen]);

  // Handle Resize Mouse Events
  const startResize = (e: React.MouseEvent, direction: 'top' | 'right' | 'top-right') => {
    e.preventDefault();
    e.stopPropagation();

    resizeDataRef.current = {
      active: true,
      direction,
      startX: e.clientX,
      startY: e.clientY,
      startWidth: size.width,
      startHeight: size.height
    };
    setIsResizing(true);
  };

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (!resizeDataRef.current.active) return;

    const { direction, startX, startY, startWidth, startHeight } = resizeDataRef.current;
    const maxW = Math.min(960, window.innerWidth - 40);
    const maxH = Math.min(900, window.innerHeight - 100);

    let newWidth = startWidth;
    let newHeight = startHeight;

    // Moving mouse UP (startY - clientY > 0) expands height
    if (direction === 'top' || direction === 'top-right') {
      const deltaY = startY - e.clientY;
      newHeight = Math.max(MIN_HEIGHT, Math.min(maxH, startHeight + deltaY));
    }

    // Moving mouse RIGHT (clientX - startX > 0) expands width
    if (direction === 'right' || direction === 'top-right') {
      const deltaX = e.clientX - startX;
      newWidth = Math.max(MIN_WIDTH, Math.min(maxW, startWidth + deltaX));
    }

    setSize({ width: newWidth, height: newHeight });
  }, []);

  const handleMouseUp = useCallback(() => {
    if (resizeDataRef.current.active) {
      resizeDataRef.current.active = false;
      setIsResizing(false);

      // Save to localStorage
      setSize(currentSize => {
        try {
          localStorage.setItem('mansa_ai_chat_width', currentSize.width.toString());
          localStorage.setItem('mansa_ai_chat_height', currentSize.height.toString());
        } catch (e) {
          console.warn('Failed to save chat size:', e);
        }
        return currentSize;
      });
    }
  }, []);

  useEffect(() => {
    if (isResizing) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    } else {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    }
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizing, handleMouseMove, handleMouseUp]);

  // Reset to default size
  const resetSize = () => {
    setSize({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT });
    try {
      localStorage.setItem('mansa_ai_chat_width', DEFAULT_WIDTH.toString());
      localStorage.setItem('mansa_ai_chat_height', DEFAULT_HEIGHT.toString());
    } catch (e) {}
  };

  const handleSend = async (textToSend?: string) => {
    const text = (textToSend || inputText).trim();
    if (!text || isLoading) return;

    const userMsg: Message = {
      id: Date.now().toString(),
      sender: 'user',
      text: text,
      timestamp: new Date().toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' })
    };

    setMessages(prev => [...prev, userMsg]);
    if (!textToSend) setInputText('');
    setIsLoading(true);

    try {
      const historyToSend = messages
        .filter(m => m.id !== 'welcome')
        .slice(-6)
        .map(m => ({ sender: m.sender, text: m.text }));

      const res = await fetch('/api/ai/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          userId: auth.currentUser?.uid || 'guAXkcygceeBkpwtFdf1n8O3dRX2',
          history: historyToSend
        })
      });

      const data = await res.json();
      const aiReply = data.ok ? data.reply : (data.error || 'عذراً، تعذر جلب الإجابة حالياً.');

      const aiMsg: Message = {
        id: (Date.now() + 1).toString(),
        sender: 'assistant',
        text: aiReply,
        timestamp: new Date().toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' })
      };

      setMessages(prev => [...prev, aiMsg]);
    } catch (err: any) {
      setMessages(prev => [
        ...prev,
        {
          id: (Date.now() + 1).toString(),
          sender: 'assistant',
          text: '⚠️ حدث خطأ في الاتصال بالذكاء الاصطناعي، يرجى المحاولة مرة أخرى.',
          timestamp: new Date().toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' })
        }
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  // Dynamic font scale based on window width (smooth & reasonable scaling - تكبير هادئ وبالمعقول)
  // Base: 390px -> scale 1.0 (fontSize ~0.88rem / 14px)
  // 600px: scale 1.08 (fontSize ~0.95rem / 15.2px)
  // 800px: scale 1.16 (fontSize ~1.02rem / 16.3px)
  // Max width (950px+): scale capped at 1.22 (fontSize ~1.07rem / 17.1px)
  const fontScale = Math.min(1.22, Math.max(1.0, 1 + ((size.width - DEFAULT_WIDTH) / 550) * 0.22));

  return (
    <>
      {/* Floating Trigger Button */}
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        style={{
          position: 'fixed',
          bottom: '24px',
          left: '24px',
          zIndex: 9999,
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          padding: '0.75rem 1.25rem',
          background: 'linear-gradient(135deg, #6366f1 0%, #8b5cf6 50%, #d946ef 100%)',
          color: '#fff',
          border: 'none',
          borderRadius: '50px',
          boxShadow: '0 8px 25px rgba(139, 92, 246, 0.45)',
          cursor: 'pointer',
          fontWeight: 'bold',
          fontSize: '0.92rem',
          transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
          transform: isOpen ? 'scale(0.95)' : 'scale(1)'
        }}
      >
        <span style={{ fontSize: '1.25rem' }}>🤖</span>
        <span>المساعد الذكي</span>
        <span style={{
          width: '8px',
          height: '8px',
          borderRadius: '50%',
          background: '#4ade80',
          boxShadow: '0 0 8px #4ade80'
        }} />
      </button>

      {/* Chat Window */}
      {isOpen && (
        <div
          style={{
            position: 'fixed',
            bottom: '85px',
            left: '24px',
            width: `${size.width}px`,
            maxWidth: 'calc(100vw - 32px)',
            height: `${size.height}px`,
            maxHeight: 'calc(100vh - 100px)',
            background: 'rgba(15, 23, 42, 0.96)',
            backdropFilter: 'blur(20px)',
            border: '1px solid rgba(139, 92, 246, 0.4)',
            borderRadius: '16px',
            boxShadow: '0 25px 50px rgba(0, 0, 0, 0.65), 0 0 30px rgba(139, 92, 246, 0.25)',
            zIndex: 9999,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            direction: 'rtl',
            userSelect: isResizing ? 'none' : 'auto',
            transition: isResizing ? 'none' : 'box-shadow 0.2s ease',
            animation: isResizing ? 'none' : 'slideUpChat 0.25s ease-out'
          }}
        >
          {/* ================= RESIZE HANDLERS (مرتبة ونظيفة) ================= */}
          {/* 1. Top Border Resize Strip */}
          <div
            onMouseDown={(e) => startResize(e, 'top')}
            title="اسحب لتعديل الارتفاع"
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: '25px',
              height: '7px',
              cursor: 'ns-resize',
              zIndex: 1000
            }}
          />

          {/* 2. Right Border Resize Strip */}
          <div
            onMouseDown={(e) => startResize(e, 'right')}
            title="اسحب لتعديل العرض"
            style={{
              position: 'absolute',
              top: '25px',
              right: 0,
              bottom: 0,
              width: '7px',
              cursor: 'ew-resize',
              zIndex: 1000
            }}
          />

          {/* 3. Top-Right Corner Handle (Clean & Aesthetic Corner Icon) */}
          <div
            onMouseDown={(e) => startResize(e, 'top-right')}
            title="اسحب لتكبير وتصغير حجم النافذة بحرية"
            style={{
              position: 'absolute',
              top: 0,
              right: 0,
              width: '24px',
              height: '24px',
              cursor: 'nesw-resize',
              zIndex: 1001,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'radial-gradient(circle at top right, rgba(168, 85, 247, 0.4) 0%, transparent 70%)',
              borderTopRightRadius: '16px',
              opacity: 0.8,
              transition: 'opacity 0.2s'
            }}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = '1')}
            onMouseLeave={(e) => (e.currentTarget.style.opacity = '0.8')}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path d="M10 2L2 10M10 6L6 10M10 10L10 10" stroke="#c084fc" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </div>

          {/* Header */}
          <div
            style={{
              padding: '0.85rem 1.25rem',
              background: 'linear-gradient(90deg, rgba(99, 102, 241, 0.22) 0%, rgba(217, 70, 239, 0.22) 100%)',
              borderBottom: '1px solid rgba(255, 255, 255, 0.1)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '1.3rem' }}>🤖</span>
              <div>
                <h3 style={{ margin: 0, fontSize: '0.98rem', color: '#fff', fontWeight: 'bold' }}>
                  مساعد منسى الذكي
                </h3>
                <span style={{ fontSize: '0.72rem', color: '#4ade80', display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#4ade80', display: 'inline-block' }} />
                  متصل بالسيرفر المباشر
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              {/* Reset Size Button */}
              {(size.width !== DEFAULT_WIDTH || size.height !== DEFAULT_HEIGHT) && (
                <button
                  type="button"
                  onClick={resetSize}
                  title="استعادة الحجم الافتراضي"
                  style={{
                    background: 'rgba(255, 255, 255, 0.08)',
                    border: 'none',
                    color: '#c4b5fd',
                    padding: '2px 8px',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    fontSize: '0.72rem',
                    fontWeight: 'bold'
                  }}
                >
                  استعادة الحجم
                </button>
              )}

              {/* Close Button */}
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                title="إغلاق الشات"
                style={{
                  background: 'rgba(255, 255, 255, 0.08)',
                  border: 'none',
                  color: '#94a3b8',
                  width: '28px',
                  height: '28px',
                  borderRadius: '50%',
                  cursor: 'pointer',
                  fontSize: '1rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  transition: 'background 0.2s'
                }}
              >
                ✕
              </button>
            </div>
          </div>

          {/* Quick Prompts Bar + Edit Pencil */}
          <div
            style={{
              padding: `${(0.5 * fontScale).toFixed(2)}rem ${(0.75 * fontScale).toFixed(2)}rem`,
              background: 'rgba(0, 0, 0, 0.3)',
              borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}
          >
            {/* Pencil Toggle Button */}
            <button
              type="button"
              onClick={() => setIsEditingPrompts(prev => !prev)}
              title={isEditingPrompts ? 'إغلاق تعديل الأسئلة' : 'تعديل أو إضافة الأسئلة السريعة'}
              style={{
                width: `${(28 * fontScale).toFixed(0)}px`,
                height: `${(28 * fontScale).toFixed(0)}px`,
                borderRadius: '50%',
                border: isEditingPrompts
                  ? '1px solid #10b981'
                  : '1px solid rgba(139, 92, 246, 0.4)',
                background: isEditingPrompts
                  ? 'rgba(16, 185, 129, 0.22)'
                  : 'rgba(139, 92, 246, 0.16)',
                color: isEditingPrompts ? '#34d399' : '#c4b5fd',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                fontSize: `${(0.82 * Math.min(1.12, fontScale)).toFixed(2)}rem`,
                transition: 'all 0.2s ease'
              }}
            >
              {isEditingPrompts ? '✓' : '✏️'}
            </button>

            {/* Scrollable Prompts Pills */}
            <div
              style={{
                display: 'flex',
                gap: '6px',
                overflowX: 'auto',
                whiteSpace: 'nowrap',
                flex: 1,
                alignItems: 'center'
              }}
            >
              {quickPrompts.length === 0 ? (
                <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                  لا توجد أسئلة ثابتة — اضغط على القلم ✏️ لإضافة أسئلتك
                </span>
              ) : (
                quickPrompts.map((prompt, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => {
                      if (isEditingPrompts) return;
                      handleSend(prompt);
                    }}
                    disabled={isLoading || isEditingPrompts}
                    style={{
                      padding: `${(4 * fontScale).toFixed(0)}px ${(10 * fontScale).toFixed(0)}px`,
                      background: 'rgba(139, 92, 246, 0.12)',
                      border: '1px solid rgba(139, 92, 246, 0.25)',
                      borderRadius: '20px',
                      color: '#c4b5fd',
                      fontSize: `${(0.75 * Math.min(1.12, fontScale)).toFixed(2)}rem`,
                      cursor: isLoading || isEditingPrompts ? 'default' : 'pointer',
                      opacity: isEditingPrompts ? 0.65 : 1,
                      flexShrink: 0
                    }}
                  >
                    {prompt}
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Quick Prompts Editor Drawer */}
          {isEditingPrompts && (
            <div
              style={{
                background: 'rgba(15, 23, 42, 0.98)',
                borderBottom: '1px solid rgba(139, 92, 246, 0.35)',
                padding: '0.85rem 1rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.6rem',
                maxHeight: '240px',
                overflowY: 'auto'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '0.82rem', fontWeight: 'bold', color: '#e2e8f0' }}>
                  ✏️ تعديل وإضافة الأسئلة السريعة
                </span>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    type="button"
                    onClick={handleResetPrompts}
                    style={{
                      background: 'rgba(255, 255, 255, 0.06)',
                      border: '1px solid rgba(255, 255, 255, 0.12)',
                      color: '#94a3b8',
                      borderRadius: '6px',
                      padding: '3px 8px',
                      fontSize: '0.72rem',
                      cursor: 'pointer'
                    }}
                  >
                    استعادة الافتراضي
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditingPrompts(false)}
                    style={{
                      background: 'rgba(16, 185, 129, 0.2)',
                      border: '1px solid rgba(16, 185, 129, 0.4)',
                      color: '#34d399',
                      borderRadius: '6px',
                      padding: '3px 10px',
                      fontSize: '0.74rem',
                      fontWeight: 'bold',
                      cursor: 'pointer'
                    }}
                  >
                    ✓ تم
                  </button>
                </div>
              </div>

              {/* Existing Editable Prompts */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {quickPrompts.map((prompt, idx) => (
                  <div key={idx} style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                    <input
                      type="text"
                      value={prompt}
                      onChange={(e) => handleUpdatePrompt(idx, e.target.value)}
                      placeholder="اكتب السؤال..."
                      style={{
                        flex: 1,
                        padding: '6px 10px',
                        borderRadius: '8px',
                        border: '1px solid rgba(139, 92, 246, 0.3)',
                        background: 'rgba(30, 41, 59, 0.85)',
                        color: '#fff',
                        fontSize: '0.82rem',
                        outline: 'none'
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => handleDeletePrompt(idx)}
                      title="حذف السؤال"
                      style={{
                        background: 'rgba(239, 68, 68, 0.15)',
                        border: '1px solid rgba(239, 68, 68, 0.35)',
                        color: '#f87171',
                        borderRadius: '8px',
                        width: '30px',
                        height: '30px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                        fontSize: '0.82rem',
                        flexShrink: 0
                      }}
                    >
                      🗑️
                    </button>
                  </div>
                ))}
              </div>

              {/* Add New Prompt Row */}
              <div style={{ display: 'flex', gap: '6px', marginTop: '2px', paddingTop: '6px', borderTop: '1px solid rgba(255, 255, 255, 0.08)' }}>
                <input
                  type="text"
                  value={newPromptText}
                  onChange={(e) => setNewPromptText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddPrompt();
                    }
                  }}
                  placeholder="أضف سؤالاً جديداً (مثلاً: شكد طلعنه اليوم؟)..."
                  style={{
                    flex: 1,
                    padding: '6px 10px',
                    borderRadius: '8px',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    background: 'rgba(30, 41, 59, 0.9)',
                    color: '#fff',
                    fontSize: '0.82rem',
                    outline: 'none'
                  }}
                />
                <button
                  type="button"
                  onClick={handleAddPrompt}
                  disabled={!newPromptText.trim()}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '8px',
                    border: 'none',
                    background: newPromptText.trim()
                      ? 'linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%)'
                      : 'rgba(255, 255, 255, 0.08)',
                    color: newPromptText.trim() ? '#fff' : '#64748b',
                    fontWeight: 'bold',
                    fontSize: '0.8rem',
                    cursor: newPromptText.trim() ? 'pointer' : 'not-allowed',
                    flexShrink: 0
                  }}
                >
                  + إضافة
                </button>
              </div>
            </div>
          )}

          {/* Messages Area */}
          <div
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: `${(1 * Math.min(1.15, fontScale)).toFixed(2)}rem`,
              display: 'flex',
              flexDirection: 'column',
              gap: '0.85rem'
            }}
          >
            {messages.map(m => (
              <div
                key={m.id}
                style={{
                  alignSelf: m.sender === 'user' ? 'flex-start' : 'flex-end',
                  maxWidth: size.width > 600 ? '82%' : '88%',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '3px'
                }}
              >
                <div
                  style={{
                    padding: `${(0.75 * Math.min(1.15, fontScale)).toFixed(2)}rem ${(1 * Math.min(1.15, fontScale)).toFixed(2)}rem`,
                    borderRadius: '12px',
                    fontSize: `${(0.88 * fontScale).toFixed(2)}rem`,
                    lineHeight: fontScale > 1.08 ? '1.7' : '1.6',
                    whiteSpace: 'pre-line',
                    background: m.sender === 'user' 
                      ? 'linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%)' 
                      : 'rgba(30, 41, 59, 0.85)',
                    color: '#fff',
                    border: m.sender === 'user' 
                      ? 'none' 
                      : '1px solid rgba(255, 255, 255, 0.08)',
                    boxShadow: '0 2px 8px rgba(0,0,0,0.2)'
                  }}
                >
                  {m.text}
                </div>
                <span
                  style={{
                    fontSize: `${(0.65 * fontScale).toFixed(2)}rem`,
                    color: '#64748b',
                    alignSelf: m.sender === 'user' ? 'flex-start' : 'flex-end',
                    padding: '0 4px'
                  }}
                >
                  {m.timestamp}
                </span>
              </div>
            ))}

            {isLoading && (
              <div
                style={{
                  alignSelf: 'flex-end',
                  background: 'rgba(30, 41, 59, 0.85)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: '12px',
                  padding: `${(0.75 * fontScale).toFixed(2)}rem ${(1 * fontScale).toFixed(2)}rem`,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  color: '#c4b5fd',
                  fontSize: `${(0.82 * fontScale).toFixed(2)}rem`
                }}
              >
                <span>⏳ جاري جلب وتحليل البيانات من السيرفر...</span>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Input Bar */}
          <div
            style={{
              padding: `${(0.75 * fontScale).toFixed(2)}rem ${(1 * fontScale).toFixed(2)}rem`,
              background: 'rgba(0, 0, 0, 0.4)',
              borderTop: '1px solid rgba(255, 255, 255, 0.1)',
              display: 'flex',
              gap: '8px',
              alignItems: 'center'
            }}
          >
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder="اسأل عن مبيعات، طلب، زبون، أو مخزن..."
              style={{
                flex: 1,
                padding: `${(0.65 * fontScale).toFixed(2)}rem ${(0.85 * fontScale).toFixed(2)}rem`,
                background: 'rgba(15, 23, 42, 0.85)',
                border: '1px solid rgba(139, 92, 246, 0.3)',
                borderRadius: '8px',
                color: '#fff',
                fontSize: `${(0.88 * fontScale).toFixed(2)}rem`,
                outline: 'none'
              }}
            />
            <button
              type="button"
              disabled={isLoading || !inputText.trim()}
              onClick={() => handleSend()}
              style={{
                padding: `${(0.65 * fontScale).toFixed(2)}rem ${(1.1 * fontScale).toFixed(2)}rem`,
                background: (!inputText.trim() || isLoading) 
                  ? '#334155' 
                  : 'linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%)',
                color: '#fff',
                border: 'none',
                borderRadius: '8px',
                fontWeight: 'bold',
                cursor: (!inputText.trim() || isLoading) ? 'not-allowed' : 'pointer',
                fontSize: `${(0.9 * fontScale).toFixed(2)}rem`,
                whiteSpace: 'nowrap'
              }}
            >
              إرسال 🚀
            </button>
          </div>
        </div>
      )}
    </>
  );
}

"use client";

import React, { useState, useRef, useEffect } from 'react';
import { auth } from '../lib/firebase';

interface Message {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestamp: string;
}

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

  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isOpen]);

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
      const res = await fetch('/api/ai/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          userId: auth.currentUser?.uid || 'guAXkcygceeBkpwtFdf1n8O3dRX2'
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

  const quickPrompts = [
    '📊 شكد مبيعاتنا ونسبة الاستلام؟',
    '🔍 وين صار طلب مصعب حقي؟',
    '📦 يا مواد قربت تخلص من المخزن؟',
    '⚠️ كم طلب راجع عدنا؟'
  ];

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
            width: '380px',
            maxWidth: 'calc(100vw - 48px)',
            height: '540px',
            maxHeight: 'calc(100vh - 120px)',
            background: 'rgba(15, 23, 42, 0.95)',
            backdropFilter: 'blur(16px)',
            border: '1px solid rgba(139, 92, 246, 0.35)',
            borderRadius: '16px',
            boxShadow: '0 20px 40px rgba(0, 0, 0, 0.6), 0 0 25px rgba(139, 92, 246, 0.2)',
            zIndex: 9999,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            direction: 'rtl',
            animation: 'slideUpChat 0.25s ease-out'
          }}
        >
          {/* Header */}
          <div
            style={{
              padding: '1rem 1.25rem',
              background: 'linear-gradient(90deg, rgba(99, 102, 241, 0.2) 0%, rgba(217, 70, 239, 0.2) 100%)',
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
            <button
              type="button"
              onClick={() => setIsOpen(false)}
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
                justifyContent: 'center'
              }}
            >
              ✕
            </button>
          </div>

          {/* Quick Prompts Bar */}
          <div
            style={{
              padding: '0.5rem 0.75rem',
              background: 'rgba(0, 0, 0, 0.3)',
              borderBottom: '1px solid rgba(255, 255, 255, 0.05)',
              display: 'flex',
              gap: '6px',
              overflowX: 'auto',
              whiteSpace: 'nowrap'
            }}
          >
            {quickPrompts.map((prompt, i) => (
              <button
                key={i}
                type="button"
                onClick={() => handleSend(prompt)}
                disabled={isLoading}
                style={{
                  padding: '4px 10px',
                  background: 'rgba(139, 92, 246, 0.12)',
                  border: '1px solid rgba(139, 92, 246, 0.25)',
                  borderRadius: '20px',
                  color: '#c4b5fd',
                  fontSize: '0.75rem',
                  cursor: isLoading ? 'not-allowed' : 'pointer',
                  flexShrink: 0
                }}
              >
                {prompt}
              </button>
            ))}
          </div>

          {/* Messages Area */}
          <div
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '1rem',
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
                  maxWidth: '85%',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '2px'
                }}
              >
                <div
                  style={{
                    padding: '0.75rem 1rem',
                    borderRadius: '12px',
                    fontSize: '0.88rem',
                    lineHeight: '1.55',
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
                    fontSize: '0.65rem',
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
                  padding: '0.75rem 1rem',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  color: '#c4b5fd',
                  fontSize: '0.82rem'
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
              padding: '0.75rem 1rem',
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
                padding: '0.65rem 0.85rem',
                background: 'rgba(15, 23, 42, 0.85)',
                border: '1px solid rgba(139, 92, 246, 0.3)',
                borderRadius: '8px',
                color: '#fff',
                fontSize: '0.88rem',
                outline: 'none'
              }}
            />
            <button
              type="button"
              disabled={isLoading || !inputText.trim()}
              onClick={() => handleSend()}
              style={{
                padding: '0.65rem 1.1rem',
                background: (!inputText.trim() || isLoading) 
                  ? '#334155' 
                  : 'linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%)',
                color: '#fff',
                border: 'none',
                borderRadius: '8px',
                fontWeight: 'bold',
                cursor: (!inputText.trim() || isLoading) ? 'not-allowed' : 'pointer',
                fontSize: '0.9rem'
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

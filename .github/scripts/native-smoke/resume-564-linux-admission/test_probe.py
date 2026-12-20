import os
import unittest
from unittest.mock import patch
import probe


class ProbeTest(unittest.TestCase):
    def test_binary_override_passes_stock_automation_argument_only(self):
        request = probe.browser_capabilities()
        self.assertEqual(request,{'capabilities':{'alwaysMatch':{
            'webkitgtk:browserOptions':{'binary':probe.MINI,'args':['--automation']}}}})

    def test_namespace_rejects_same_missing_or_capable(self):
        clean = {**{k:'0'*16 for k in probe.CAPS},'NoNewPrivs':'1'}
        self.assertTrue(probe.security(clean,10001,'net:[1]','net:[2]'))
        for uid,outer,inner,status in [(0,'net:[1]','net:[2]',clean),(1,'net:[2]','net:[2]',clean),
                                      (1,None,'net:[2]',clean),(1,'net:[1]','net:[2]',{**clean,'CapBnd':'1'}),
                                      (1,'net:[1]','net:[2]',{**clean,'NoNewPrivs':'0'})]:
            self.assertFalse(probe.security(status,uid,outer,inner))

    def test_routes_allow_ipv4_and_ipv6_loopback_only(self):
        link = {'ifname':'lo','flags':['UP','LOOPBACK']}
        v4, v6 = [{'dev':'lo','dst':'127.0.0.0/8'}], [{'dev':'lo','dst':'::1'}]
        self.assertTrue(probe.route_only([link],v4,v6))
        for bad in [{'dev':'lo','dst':'default'}, {'dev':'eth0','dst':'::1'},
                    {'dev':'lo','dst':'::/0'}, {'dev':'lo','dst':'127.0.0.1','gateway':'127.0.0.2'},
                    {'dev':'lo','dst':'127.0.0.1','nexthops':[]}]:
            self.assertFalse(probe.route_only([link],v4,v6+[bad]))
        self.assertFalse(probe.route_only([link,{'ifname':'eth0'}],v4,v6))
        self.assertFalse(probe.route_only([{**link,'flags':['LOOPBACK']}],v4,v6))

    def test_x11_exact_single_modal_and_transient_owner(self):
        parent = (1,None,True,False,'Parent')
        dialog = (2,1,True,True,probe.TITLE)
        self.assertEqual(probe.xdialog([parent,dialog],'Parent'),2)
        for bad in [(2,9,True,True,probe.TITLE),(2,1,False,True,probe.TITLE),
                    (2,1,True,False,probe.TITLE),(2,1,True,True,'Wrong')]:
            self.assertIsNone(probe.xdialog([parent,bad],'Parent'))
        self.assertIsNone(probe.xdialog([parent,dialog,(3,*dialog[1:])],'Parent'))

    def test_atspi_refuses_foreign_even_with_matching_text_and_button(self):
        target, other, body = 10, 11, probe.BODY
        choose = lambda labels,buttons: probe.atspi_choice(target,body,labels,buttons)
        self.assertEqual(choose([(target,body)],[(target,'Cancel',True),(target,'OK',True)]),1)
        self.assertIsNone(choose([(other,body)],[(other,'OK',True)]))
        self.assertIsNone(choose([(target,body)],[(other,'OK',True)]))
        self.assertIsNone(choose([(target,probe.WRONG)],[(target,'OK',True)]))
        self.assertIsNone(choose([(target,body)],[(target,'OK',False)]))
        self.assertIsNone(choose([(target,body)],[(target,'OK',True),(other,'OK',True)]))

    def test_only_single_click_action_allowed(self):
        self.assertEqual(probe.action_index(['expand','click']),1)
        self.assertIsNone(probe.action_index(['press']))
        self.assertIsNone(probe.action_index(['click','click']))

    def test_pid_binding_happens_before_x11_read(self):
        proc = probe.Process(os.getpid(),'1','/synthetic',1,1)
        with patch.object(probe,'owned',return_value=probe.Process(proc.pid,'2',proc.image,1,1)), patch.object(probe,'cmd') as command:
            with self.assertRaisesRegex(probe.Refused,'gtk-owner'):
                probe.xwindows(proc,{})
            command.assert_not_called()


if __name__ == '__main__':
    unittest.main()
